import { isExaConfigured } from '@/lib/research/exa-client';
import { isTypeSafeConfigured } from '@/lib/ai/typesafe-client';
import { themeBoardQuery } from '@/lib/business-themes/board-query';
import { GroupingConflict, rememberLinks, undoLinks } from '@/lib/business-themes/history';
import { publicMarketSources } from '@/lib/business-themes/market';
import { isDeepStrictEqual } from 'node:util';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { groupBusinessThemes, type ThemeCandidate } from '@/lib/ai/services/business-theme-grouper';
import {
  assignOrphansToThemes,
  MAX_ORPHANS_PER_RUN,
} from '@/lib/ai/services/incremental-theme-assign';
import { opportunityHasEligibleSourceSql } from '@/lib/conversations/classification';

/**
 * Temas de negócio: o agrupamento que transforma 20 cards em ~5 decisões.
 *
 * GET  lê o cache (app_business_themes + app_business_theme_members) e diz se
 *      ele está desatualizado. Nunca chama a IA — abrir a página não pode
 *      gastar cota da Azure.
 * POST recalcula o conjunto elegível ou encaixa só os órfãos, conforme o modo.
 */

interface ThemeRow {
  id: string;
  name: string;
  rationale: string | null;
  status: string;
  notes: string | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  market_saturation: number | null;
  market_confidence: number | null;
  market_sources: unknown;
  market_query: string | null;
  market_big_players: number | null;
  market_content_only: boolean | null;
  market_scanned_at: string | null;
  updated_at: string;
  opportunity_ids: string[];
  conversation_count: number;
  conversation_titles: string[];
}

export interface ThemeDTO {
  id: string;
  name: string;
  rationale: string | null;
  /** Decisão do operador sobre o tema: ativo | priorizado | arquivado. */
  status: string;
  /** Anotação do operador. Sobrevive ao reagrupamento. */
  notes: string | null;
  /** Conversa mais antiga do tema — desde quando o assunto aparece. */
  firstSeenAt: string | null;
  /** Conversa mais recente — responde "está esfriando?". */
  lastSeenAt: string | null;
  /** Leitura de mercado: 0 sem oferta na amostra … 3 consolidado. Null = nunca medido. */
  marketSaturation: number | null;
  marketConfidence: number | null;
  marketQuery: string | null;
  marketSources: Array<{ title: string; url: string }>;
  /** Probabilidade de haver grande consultoria entre os fornecedores. */
  marketBigPlayers: number | null;
  /** A busca achou conteúdo, não ofertas — a leitura pede conferência. */
  marketContentOnly: boolean | null;
  /** Quando foi medido. Leitura antiga não vale como se fosse de hoje. */
  marketScannedAt: string | null;
  updatedAt: string;
  opportunityIds: string[];
  /** Conversas distintas que sustentam o tema — a recorrência real. */
  conversationCount: number;
  /** Títulos das conversas, para mostrar de onde o tema vem sem abrir os cards. */
  conversationTitles: string[];
}

const toDTO = (r: ThemeRow): ThemeDTO => ({
  id: r.id,
  name: r.name,
  rationale: r.rationale,
  status: r.status,
  notes: r.notes,
  firstSeenAt: r.first_seen_at,
  lastSeenAt: r.last_seen_at,
  marketSaturation: r.market_saturation,
  marketConfidence: r.market_confidence,
  marketQuery: r.market_query,
  marketSources: publicMarketSources(r.market_sources),
  marketBigPlayers: r.market_big_players,
  marketContentOnly: r.market_content_only,
  marketScannedAt: r.market_scanned_at,
  updatedAt: r.updated_at,
  opportunityIds: r.opportunity_ids,
  conversationCount: r.conversation_count,
  conversationTitles: r.conversation_titles,
});

/** Negócios que ainda não caíram em nenhum tema — o motivo de regerar. */
const COUNT_UNGROUPED = `
  SELECT count(*)::int AS n,
         EXISTS (SELECT 1 FROM app_business_themes t JOIN app_business_theme_members m ON m.theme_id=t.id
                  WHERE t.status <> 'arquivado') AS has_active
    FROM app_opportunities o
   WHERE o.status IS DISTINCT FROM 'descartada'
     AND ${opportunityHasEligibleSourceSql('o')}
     AND NOT EXISTS (
     SELECT 1 FROM app_business_theme_members m WHERE m.opportunity_id = o.id
   )`;

async function readBoard(params?: URLSearchParams) {
  const query = themeBoardQuery(params);
  const [themes, ungrouped] = await Promise.all([
    pool.query<ThemeRow>(query.sql, query.values),
    pool.query<{ n: number; has_active: boolean }>(COUNT_UNGROUPED),
  ]);
  const rows = themes.rows.map(toDTO);
  return {
    data: rows.filter(t => t.status !== 'arquivado' && t.opportunityIds.length),
    // O seletor de restauração precisa apenas do identificador e do nome.
    archived: rows.filter(t => t.status === 'arquivado').map(t => ({
      id: t.id, name: t.name, memberCount: t.opportunityIds.length,
    })),
    dormant: rows.filter(t => t.status !== 'arquivado' && !t.opportunityIds.length)
      .map(t => ({ id: t.id, name: t.name, status: t.status })),
    ungrouped: ungrouped.rows[0].n,
    hasActive: ungrouped.rows[0].has_active,
    marketEnabled: isExaConfigured() && isTypeSafeConfigured(),
  };
}

export async function GET(request: NextRequest) {
  try {
    return NextResponse.json(await readBoard(request.nextUrl.searchParams));
  } catch {
    console.error('[API] Falha ao carregar os temas');
    return NextResponse.json({ error: 'Falha ao carregar os temas' }, { status: 500 });
  }
}

/**
 * Só reserva a conexão depois da inferência. A trava serializa as trocas e os
 * encaixes, permitindo leituras. A segunda leitura vê a última troca confirmada.
 */
async function publish<T>(save: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'LOCK TABLE app_business_theme_members, app_business_themes IN SHARE ROW EXCLUSIVE MODE'
    );
    const value = await save(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function updateWindows(client: PoolClient, themeIds: string[]) {
  await client.query(
    `WITH janela AS (
       SELECT m.theme_id, min(c.date) AS primeira, max(c.date) AS ultima
         FROM app_business_theme_members m
         JOIN app_opportunity_sources s ON s.opportunity_id = m.opportunity_id
         JOIN conversations c ON c.id::text = s.conversation_id::text
        WHERE m.theme_id = ANY($1::text[])
        GROUP BY m.theme_id
     )
     UPDATE app_business_themes t
        SET first_seen_at = LEAST(COALESCE(t.first_seen_at, j.primeira), j.primeira),
            last_seen_at  = GREATEST(COALESCE(t.last_seen_at, j.ultima), j.ultima),
            updated_at = now()
       FROM janela j
      WHERE j.theme_id = t.id`,
    [[...new Set(themeIds)]]
  );
}

type Reader = Pick<PoolClient, 'query'>;

async function readIncremental(db: Reader) {
  const themes = await db.query<{ id: string; name: string; rationale: string | null }>(
    `SELECT id, name, rationale FROM app_business_themes WHERE status <> 'arquivado' ORDER BY id`
  );
  const orphans = await db.query<{ id: string; title: string; pain: string | null; context: string | null }>(
    `SELECT o.id, o.title, o.pain, o.context
       FROM app_opportunities o
      WHERE o.status IS DISTINCT FROM 'descartada'
        AND ${opportunityHasEligibleSourceSql('o')}
        AND NOT EXISTS (
          SELECT 1 FROM app_business_theme_members m WHERE m.opportunity_id = o.id
        )
      ORDER BY o.created_at ASC, o.id
      LIMIT ${MAX_ORPHANS_PER_RUN}`
  );
  return { themes: themes.rows, orphans: orphans.rows };
}

async function assignIncremental() {
  const input = await readIncremental(pool);
  if (!input.orphans.length) {
    return NextResponse.json({
      ...await readBoard(), assigned: [], needsOperator: [], message: 'Nada a encaixar.',
    });
  }
  if (!input.themes.length) {
    return NextResponse.json(
      { error: 'Sem temas ativos. Solicite o agrupamento completo para formar os primeiros temas.' },
      { status: 409 }
    );
  }

  const res = await assignOrphansToThemes(
    input.orphans.map((o) => ({ ...o, pain: o.pain ?? '', context: o.context ?? '' })),
    input.themes
  );
  if (res.unavailable) {
    return NextResponse.json(
      { error: 'Roteamento indisponível. Os negócios continuam pendentes de encaixe.' },
      { status: 503 }
    );
  }

  let changeId: string | null = null;
  if (res.assigned.length) {
    const pending = new Set(input.orphans.map((o) => o.id));
    const active = new Set(input.themes.map((t) => t.id));
    if (res.assigned.some((a) => !pending.delete(a.opportunityId) || !active.has(a.themeId))) {
      return NextResponse.json({ error: 'Encaixe inválido. Nenhum vínculo alterado.' }, { status: 502 });
    }
    const themeIds = res.assigned.map((a) => a.themeId);
    changeId = await publish(async (client) => {
      if (!isDeepStrictEqual(input, await readIncremental(client))) throw new GroupingConflict();
      const inserted = await client.query(
        `INSERT INTO app_business_theme_members (opportunity_id, theme_id)
         SELECT * FROM unnest($1::text[], $2::text[])
         ON CONFLICT (opportunity_id) DO NOTHING`,
        [res.assigned.map((a) => a.opportunityId), themeIds]
      );
      if (inserted.rowCount !== res.assigned.length) throw new GroupingConflict();
      await updateWindows(client, themeIds);
      return rememberLinks(client, res.assigned.map(a => a.opportunityId), new Map());
    });
  }

  const parts = [
    res.assigned.length ? `${res.assigned.length} negócio(s) encaixado(s) em temas existentes` : null,
    res.needsNewTheme.length ? `${res.needsNewTheme.length} sem tema parecido` : null,
    res.needsOperator.length ? `${res.needsOperator.length} em dúvida` : null,
  ].filter(Boolean);
  return NextResponse.json({
    ...await readBoard(),
    changeId,
    assigned: res.assigned,
    needsOperator: res.needsOperator,
    message: (parts.join(', ') || 'Nada a encaixar') + '.',
  });
}

type CandidateSnapshot = ThemeCandidate & {
  theme_id: string | null;
  member_version: string | null;
  theme_version: string | null;
};

async function readCandidates(db: Reader) {
  // xmin identifica a versão da linha durante a rodada, inclusive se um
  // vínculo foi substituído e voltou ao mesmo tema durante a inferência.
  const result = await db.query<CandidateSnapshot>(
    `SELECT o.id, o.title, o.type, o.subtype, m.theme_id,
            m.xmin::text AS member_version, t.xmin::text AS theme_version
       FROM app_opportunities o
       LEFT JOIN app_business_theme_members m ON m.opportunity_id = o.id
       LEFT JOIN app_business_themes t ON t.id = m.theme_id
      WHERE o.status IS DISTINCT FROM 'descartada'
        AND ${opportunityHasEligibleSourceSql('o')}
        -- O modelo não pode fazer uma decisão humana desaparecer ao renomear o tema.
        AND (m.theme_id IS NULL OR (t.status = 'ativo' AND t.notes IS NULL))
      ORDER BY o.created_at ASC, o.id`
  );
  return result.rows;
}

const modeSchema = z.union([
  z.object({ mode: z.enum(['incremental', 'full']).optional() }).strict(),
  z.object({ mode: z.literal('undo'), changeId: z.string().uuid() }).strict(),
]);

export async function POST(request: NextRequest) {
  try {
    // Compatibilidade com a primeira formação e clientes antigos sem corpo.
    const body = request.body === null ? {} : await request.json().catch(() => null);
    const parsed = modeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Modo de agrupamento inválido.' }, { status: 400 });
    }
    if (parsed.data.mode === 'undo') {
      const { changeId } = parsed.data;
      await publish(client => undoLinks(client, changeId));
      return NextResponse.json({ ...await readBoard(), message: 'Vínculos anteriores restaurados.' });
    }
    if (parsed.data.mode === 'incremental') return await assignIncremental();

    const candidates = await readCandidates(pool);
    if (!candidates.length) {
      return NextResponse.json({ error: 'Nenhum negócio disponível para agrupar. Temas priorizados, arquivados ou anotados mantêm seus vínculos.' }, { status: 400 });
    }

    const result = await groupBusinessThemes(candidates);
    if (!result.success) {
      const status = result.error.code === 'RATE_LIMIT' ? 429
        : result.error.code === 'VALIDATION_ERROR' ? 400
        : 502;
      return NextResponse.json({ error: result.error.message }, { status });
    }

    const previous = new Map(candidates.map((o) => [o.id, o.theme_id]));
    const remaining = new Set(previous.keys());
    const ids = result.data.flatMap((theme) => theme.opportunityIds);
    if (ids.some((id) => !remaining.delete(id)) || remaining.size) {
      return NextResponse.json(
        { error: 'Agrupamento incompleto ou inválido. Os vínculos anteriores foram preservados.' },
        { status: 502 }
      );
    }

    // A mesma oferta pode aparecer em vários lotes. Cada slug só pode ocorrer
    // uma vez no UPSERT em lote, que mantém a transação curta até no teto de 400.
    const themes = new Map<string, { name: string; rationale: string | null }>();
    const memberSlugs: string[] = [];
    for (const theme of result.data) {
      const slug = theme.name.trim().toLowerCase().replace(/\s+/g, ' ');
      themes.set(slug, {
        name: theme.name,
        rationale: theme.rationale || themes.get(slug)?.rationale || null,
      });
      memberSlugs.push(...theme.opportunityIds.map(() => slug));
    }
    const slugs = [...themes.keys()];
    const values = [...themes.values()];

    const changeId = await publish(async (client) => {
      if (!isDeepStrictEqual(candidates, await readCandidates(client))) throw new GroupingConflict();

      // A identidade por slug preserva prioridade, histórico e notas do operador.
      const upserted = await client.query<{ id: string; slug: string }>(
        `INSERT INTO app_business_themes (id, name, slug, rationale)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
         ON CONFLICT (slug) DO UPDATE
            SET name = EXCLUDED.name,
                rationale = COALESCE(EXCLUDED.rationale, app_business_themes.rationale),
                updated_at = now()
          WHERE app_business_themes.status <> 'arquivado'
         RETURNING id, slug`,
        [slugs.map(() => crypto.randomUUID()), values.map((t) => t.name), slugs, values.map((t) => t.rationale)]
      );
      const bySlug = new Map(upserted.rows.map((t) => [t.slug, t.id]));
      const themeIds = memberSlugs.map((slug) => {
        const id = bySlug.get(slug);
        if (!id) throw new GroupingConflict('arquivado');
        return id;
      });

      // Uma troca só altera os vínculos dos candidatos que mudaram de tema.
      const changed = ids.filter((id, i) => previous.get(id) !== themeIds[i]);
      const saved = await client.query(
        `INSERT INTO app_business_theme_members AS m (opportunity_id, theme_id)
         SELECT * FROM unnest($1::text[], $2::text[])
         ON CONFLICT (opportunity_id) DO UPDATE
            SET theme_id = EXCLUDED.theme_id, created_at = now()
          WHERE m.theme_id IS DISTINCT FROM EXCLUDED.theme_id`,
        [ids, themeIds]
      );
      if (saved.rowCount !== changed.length) throw new GroupingConflict();
      await updateWindows(client, themeIds);

      // Sem membros é um estado calculado. Arquivar é uma decisão do operador.
      return rememberLinks(client, changed, previous);
    });

    return NextResponse.json({
      ...await readBoard(),
      changeId,
      message: `${themes.size} tema(s) a partir de ${candidates.length} negócio(s).`,
    });
  } catch (error) {
    if (error instanceof GroupingConflict) {
      return NextResponse.json(
        { error: error.message === 'arquivado'
          ? 'A proposta usaria um tema arquivado. Confira os temas arquivados antes de agrupar.'
          : 'Os negócios ou temas mudaram. Atualize o painel antes de tentar novamente.' },
        { status: 409 }
      );
    }
    console.error('[API] Falha ao agrupar os negócios');
    return NextResponse.json({ error: 'Falha ao agrupar os negócios' }, { status: 500 });
  }
}
