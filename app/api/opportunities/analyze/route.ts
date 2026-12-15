import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { lockConversations, MiningConflict, revision, runMining, type Receipt } from '@/lib/ai/mining-run';
import { publishOpportunities } from '@/lib/ai/publish-opportunities';
import { z } from 'zod';
import {
  analyzeOpportunityBatch,
  type BatchConversation, type BatchAnalyzeResponse,
} from '@/lib/ai/services/opportunity-batch-analyzer';
import { miningEligibleSql } from '@/lib/conversations/classification';

/**
 * Gera Novos Negócios a partir de um RANGE de reuniões.
 *
 * Três modos de seleção (body JSON):
 *   { mode: 'period', from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }  — primeiras 40 elegíveis
 *   { mode: 'selection', conversationIds: [...] }             — seleção manual
 *   { mode: 'single', conversationId: '...' }                 — uma conversa só
 *
 * Sem body (compat com o botão antigo), cai no modo 'pending': as conversas
 * processadas que ainda não geraram nenhuma oportunidade, limitadas a 20.
 *
 * Diferente do fluxo antigo (1 conversa → 1 análise), aqui a IA lê o conjunto
 * inteiro e uma oportunidade pode nascer com várias conversas de origem.
 */

const MAX_CONVERSATIONS = 40;
const conversationId = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);

interface ConversationRow {
  id: string;
  type: string;
  eligible: number;
  title: string | null;
  date: string | null;
  transcription: string;
  summary: string | null;
  topics: string | null;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const mode: string = typeof body?.mode === 'string' ? body.mode : 'pending';

    const cursor = z.object({ date: z.iso.date().nullable(), id: conversationId }).optional().safeParse(body?.cursor);
    if (!cursor.success || !['period', 'pending', 'selection', 'single'].includes(mode)) {
      return NextResponse.json({ error: 'Recorte inválido.' }, { status: 400 });
    }
    const after = cursor.data;
    let rows: ConversationRow[];
    let label: string;

    // Base comum: só conversa processada e com transcrição real.
    const details = body?.preview === true ? '' : ', c.type, c.title, c.transcription, c.summary, c.topics';
    const BASE = `SELECT count(*) OVER ()::int AS eligible, c.id::text AS id, c.date::text AS date${details}
                    FROM conversations c
                   WHERE c.status = 'processado'
                     AND c.transcription IS NOT NULL
                     AND c.transcription ~ '[^[:space:]]'
                     AND ${miningEligibleSql('c.type')}`;

    if (mode === 'period') {
      const from = typeof body?.from === 'string' ? body.from : null;
      const to = typeof body?.to === 'string' ? body.to : null;
      if (!from || !to || from > to || !z.iso.date().safeParse(from).success ||
          !z.iso.date().safeParse(to).success || after?.date === null) {
        return NextResponse.json(
          { error: 'Modo período exige "from" e "to" no formato YYYY-MM-DD.' },
          { status: 400 }
        );
      }
      const res = await pool.query<ConversationRow>(
        `${BASE} AND c.date >= $1::date AND c.date <= $2::date
          AND ($3::date IS NULL OR (c.date,c.id) > ($3::date,$4::uuid))
          ORDER BY c.date ASC, c.id LIMIT ${MAX_CONVERSATIONS}`,
        [from, to, after?.date ?? null, after?.id ?? null]
      );
      rows = res.rows;
      label = `período ${from} a ${to}`;
    } else if (mode === 'selection') {
      const ids: unknown = body?.conversationIds;
      if (!Array.isArray(ids) || !ids.length) {
        return NextResponse.json(
          { error: 'Modo seleção exige "conversationIds" com ao menos um id.' },
          { status: 400 }
        );
      }
      const clean = [...new Set(ids.filter((x): x is string => typeof x === 'string'))];
      if (clean.length > MAX_CONVERSATIONS || !ids.every(id => conversationId.safeParse(id).success)) {
        return NextResponse.json({ error: 'Selecione até 40 IDs de conversa válidos.' }, { status: 400 });
      }
      const res = await pool.query<ConversationRow>(
        `${BASE} AND c.id = ANY($1::uuid[]) ORDER BY c.date ASC, c.id`,
        [clean]
      );
      rows = res.rows;
      if (rows.length !== clean.length) {
        return NextResponse.json({ error: 'Confira as conversas selecionadas. Há itens indisponíveis ou inelegíveis.' }, { status: 409 });
      }
      label = `${rows.length} conversa(s) selecionada(s)`;
    } else if (mode === 'single') {
      const id = typeof body?.conversationId === 'string' ? body.conversationId : null;
      if (!conversationId.safeParse(id).success) {
        return NextResponse.json(
          { error: 'Modo conversa única exige "conversationId".' },
          { status: 400 }
        );
      }
      const res = await pool.query<ConversationRow>(`${BASE} AND c.id = $1::uuid LIMIT 1`, [id]);
      rows = res.rows;
      label = 'conversa única';
    } else {
      // Compat: conversas processadas que ainda não geraram oportunidade.
      const res = await pool.query<ConversationRow>(
        `${BASE} AND NOT EXISTS (SELECT 1 FROM app_opportunities o WHERE o.conversation_id = c.id)
           AND NOT EXISTS (
             SELECT 1 FROM app_opportunity_sources s JOIN app_opportunities o ON o.id = s.opportunity_id
              WHERE s.conversation_id = c.id::text
           )
          AND ($2::uuid IS NULL OR COALESCE(c.date,'-infinity'::date) < COALESCE($1::date,'-infinity'::date)
            OR (c.date IS NOT DISTINCT FROM $1::date AND c.id > $2::uuid))
          ORDER BY c.date DESC NULLS LAST, c.id LIMIT 20`,
        [after?.date ?? null, after?.id ?? null]
      );
      rows = res.rows;
      label = 'conversas pendentes';
    }

    const eligible = rows[0]?.eligible ?? 0;
    const last = rows.at(-1);
    const nextCursor = last && eligible > rows.length ? { date: last.date, id: last.id } : null;
    if (body?.preview === true) {
      return NextResponse.json({ eligible, selected: rows.length, nextCursor });
    }

    if (!rows.length) {
      return NextResponse.json({
        data: [],
        processed: 0,
        message: `Nenhuma conversa elegível em ${label}.`,
      });
    }

    const items: BatchConversation[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      date: r.date,
      transcription: r.transcription,
      summary: r.summary,
      topics: r.topics,
    }));

    const runId = z.string().uuid().optional().safeParse(body?.runId);
    if (!runId.success) return NextResponse.json({ error: 'Identificador de rodada inválido.' }, { status: 400 });
    const ids = rows.map(r => r.id);
    if (after && mode !== 'single' && mode !== 'selection' && rows.length === 1) {
      return NextResponse.json({ data: [], eligible, processed: 0, nextCursor: null,
        message: 'Resta uma reunião. Selecione-a junto com outra conversa para avaliar recorrência ou use a análise individual.' });
    }
    type Published = Pick<Awaited<ReturnType<typeof publishOpportunities>>, 'created' | 'expanded' | 'skipped'>;
    type Result = Published & { groups: number; cached: boolean; coverage?: Receipt['coverage'] };
    const result = await runMining<Extract<BatchAnalyzeResponse, { success: true }>, Result>({
      key: revision(['batch', mode, runId.data, items, rows.map(r => r.type)]),
      generate: async () => {
        const generated = await analyzeOpportunityBatch(items);
        return generated.success ? { success: true, data: generated } : generated;
      },
      validate: async tx => {
        const current = await lockConversations(tx, ids);
        for (const row of current) {
          const input = rows.find(r => r.id === row.id);
          if (!input || row.status !== 'processado' || input.type !== row.type || input.date !== row.dateText ||
              input.transcription !== row.transcription || input.summary !== row.summary ||
              input.topics !== row.topics || input.title !== row.title) {
            throw new MiningConflict('As conversas mudaram. Atualize a seleção e tente de novo.');
          }
        }
        return current;
      },
      publish: async (tx, current, generated) => {
        const { created, expanded, skipped, receipt } = await publishOpportunities(tx, current, generated.data);
        const groups = generated.groups;
        const coverage = { eligible, selected: rows.length, material: generated.form, mode, completedAt: new Date().toISOString() };
        return { value: { created, expanded, skipped, groups, cached: false, coverage }, receipt: { ...receipt, groups, coverage } };
      },
      replay: async (_tx, _rows, receipt) => ({
        created: [], expanded: 0, skipped: Object.keys(receipt.sources).length, groups: receipt.groups ?? 0, cached: true, coverage: receipt.coverage,
      }),
    });
    if (!result.success) {
      const status = result.error.code === 'RATE_LIMIT' ? 429 : 500;
      return NextResponse.json({ error: result.error.message }, { status });
    }
    const { created, expanded, groups, skipped, cached, coverage } = result.data;
    return NextResponse.json({
      data: created, processed: rows.length, eligible, nextCursor, groups, expanded, skipped, cached, coverage,
      message:
        `${created.length} oportunidade(s) nova(s) em ${rows.length} de ${eligible} conversa(s) elegíveis — ${label}.` +
        (expanded ? ` ${expanded} oportunidade(s) receberam novas fontes.` : '') +
        (coverage?.material === 'resumo' ? ' Leitura por extratos.' : '') +
        (cached ? ' Análise anterior reutilizada.' : '') +
        (eligible > rows.length ? ' Há conversas fora deste recorte.' : ''),
    });
  } catch (error) {
    if (error instanceof MiningConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[API] Falha ao analisar o conjunto de conversas');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
