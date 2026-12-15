import { createHash } from 'node:crypto';
import { analyzeContext } from '@/lib/qualification/contextual';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { readSpeakerSides, speakerLabel, SPEAKER_SIDES_VERSION } from '@/lib/conversations/speaker-sides-store';
import type { QualificationInput } from '@/lib/qualification/engine';
import { miningEligibleSql } from '@/lib/conversations/classification';
import { pool } from '@/lib/db';
import { screenConversation } from '@/lib/qualification/engine';
import { qualificationEnabled } from '@/lib/qualification/query';

const PAGE_SIZE = 25;
const position = z.strictObject({
  date: z.iso.date().refine(date => !date.startsWith('0000-')).nullable(),
  id: z.guid(),
  includeLinked: z.boolean(),
});

function decode(raw: string) {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(raw)) return null;
  try {
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.toString('base64url') !== raw) return null;
    return position.parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    return null;
  }
}

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

interface Source {
  id: string;
  date: string | null;
  title: string | null;
  transcription: string;
  linked: boolean;
  type: string;
  sides: unknown;
}

// NULL = sem vínculo, false = apenas descartadas, true = ao menos uma ativa.
// Agregar antes da paginação evita repetir reuniões com múltiplas origens.
const eligibleSources = `
  WITH links AS (
    SELECT conversation_id::text AS meeting, status FROM app_opportunities
    UNION ALL
    SELECT s.conversation_id, o.status FROM app_opportunity_sources s
    JOIN app_opportunities o ON o.id = s.opportunity_id
  ), linked AS (
    SELECT meeting, bool_or(status IS DISTINCT FROM 'descartada') AS active
    FROM links WHERE meeting IS NOT NULL GROUP BY meeting
  )
  SELECT c.id, c.date::text AS date, c.title, c.type, c.transcription, l.active IS TRUE AS linked,
    CASE WHEN m.metadata->>'speaker_sides_revision' = md5(c.transcription)
      THEN m.metadata->'speaker_sides' END AS sides
  FROM conversations c JOIN meetings m ON m.id = c.id
  LEFT JOIN linked l ON l.meeting = c.id::text
  WHERE c.status = 'processado' AND c.transcription ~ '[^[:space:]]'
    AND ${miningEligibleSql('c.type')}
    AND (l.active IS NULL OR ($1::boolean AND l.active))`;

const contextEnabled = () => process.env.COMMERCIAL_CONTEXT_ENABLED === 'true' && Boolean(process.env.TYPESAFE_API_KEY?.trim());

function contextualSource(source: Source) {
  return source.type !== 'reuniao_interna' && source.type !== 'informal';
}

// Somente os lados ligados à versão atual. Não chamar o classificador de
// falantes nesta rota nem inferir autoria pela ordem em que alguém aparece.
function verifiedSides(source: Source) {
  const stored = readSpeakerSides({ speaker_sides: source.sides });
  const sides: QualificationInput['sides'] = {};
  if (stored?.v === SPEAKER_SIDES_VERSION) {
    for (const item of stored.sides) {
      const label = speakerLabel(item.label);
      if (!/^(Speaker|Locutor) \d+$/.test(label)) continue;
      sides[label] = sides[label] && sides[label] !== item.side ? 'indeterminado' : item.side;
    }
  }
  return sides;
}

function revision({ id, title, date, transcription, linked, type, sides }: Source) {
  return createHash('sha256').update(JSON.stringify([id, title, date, transcription, linked, type, sides])).digest('hex');
}

export async function GET(request: NextRequest) {
  if (!qualificationEnabled()) return reply({ error: 'Triagem desativada.' }, 403);
  const params = request.nextUrl.searchParams;
  const mode = params.get('includeLinked') ?? 'false';
  const includeLinked = mode === 'true';
  const raw = params.get('cursor');
  const after = raw === null ? null : decode(raw);
  if (params.getAll('includeLinked').length > 1 || params.getAll('cursor').length > 1 ||
      !['true', 'false'].includes(mode) || (raw !== null && after?.includeLinked !== includeLinked)) {
    return reply({ error: 'Parâmetros de triagem inválidos.' }, 400);
  }

  try {
    const { rows } = await pool.query<Source>(`${eligibleSources}
        AND ($2::uuid IS NULL OR
             c.date < $3::date OR (c.date IS NULL AND $3::date IS NOT NULL) OR
             (c.date IS NOT DISTINCT FROM $3::date AND c.id > $2::uuid))
      ORDER BY c.date DESC NULLS LAST, c.id
      LIMIT $4`, [includeLinked, after?.id ?? null, after?.date ?? null, PAGE_SIZE + 1]);

    const page = rows.slice(0, PAGE_SIZE);
    const data = page.flatMap(({ id, title, date, transcription, linked }) => {
      const signal = screenConversation(transcription);
      return signal ? [{
        meetingId: id, title, date, linked, cue: signal.cue, excerpt: transcription.slice(...signal.span),
      }] : [];
    });
    const last = page.at(-1);
    const nextCursor = last && rows.length > PAGE_SIZE
      ? Buffer.from(JSON.stringify({ date: last.date, id: last.id, includeLinked })).toString('base64url')
      : null;
    // A análise contextual precisa alcançar também as conversas sem pista local.
    const contextSources = contextEnabled() ? page.filter(contextualSource).map(source => ({
      meetingId: source.id, title: source.title, date: source.date,
      linked: source.linked, revision: revision(source),
    })) : undefined;
    return reply({ data, scanned: page.length, nextCursor, contextSources });
  } catch {
    return reply({ error: 'Não foi possível consultar as conversas.' }, 500);
  }
}

const selection = z.strictObject({
  meetingId: z.guid(), revision: z.string().regex(/^[a-f0-9]{64}$/), includeLinked: z.boolean(),
});
type Job = { controller: AbortController; waiting: number; result: ReturnType<typeof analyzeContext> };
const pending = new Map<string, Job>();
const changed = () => reply({ error: 'A conversa mudou. Reinicie a triagem.' }, 409);

async function currentSource(input: z.infer<typeof selection>) {
  const { rows } = await pool.query<Source>(`${eligibleSources} AND c.id = $2::uuid`,
    [input.includeLinked, input.meetingId]);
  const source = rows[0];
  return source && contextualSource(source) && revision(source) === input.revision ? source : null;
}

// Um cancelamento não interrompe a consulta de outra aba que ainda aguarda.
// Quando todos saem, não iniciar outra chamada paga.
async function consult(source: Source, key: string, signal: AbortSignal) {
  if (signal.aborted) return null;
  let job = pending.get(key);
  if (!job) {
    const controller = new AbortController();
    const result = analyzeContext(source.transcription, undefined, {
      sides: verifiedSides(source), signal: controller.signal,
    });
    job = { controller, waiting: 0, result };
    pending.set(key, job);
  }
  job.waiting++;
  let released = false;
  function leave() {
    if (!job || released) return;
    released = true;
    job.waiting--;
    if (!job.waiting && pending.get(key) === job) {
      pending.delete(key);
      job.controller.abort();
    }
  }
  signal.addEventListener('abort', leave, { once: true });
  try {
    return await job.result.catch(() => null);
  } finally {
    signal.removeEventListener('abort', leave);
    leave();
  }
}

export async function POST(request: NextRequest) {
  if (!qualificationEnabled() || !contextEnabled()) return reply({ error: 'Análise desativada.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return reply({ error: 'Formato inválido.' }, 400);
  const input = selection.safeParse(await request.json().catch(() => null));
  if (!input.success) return reply({ error: 'Seleção inválida.' }, 400);

  try {
    const source = await currentSource(input.data);
    if (!source) return changed();
    // A chave inclui a reunião e a revisão da evidência. As conexões ficam
    // livres durante as chamadas externas. Nunca reutilizar um resultado antigo.
    const data = await consult(source, input.data.revision, request.signal);
    if (!data || request.signal.aborted) return reply({ error: 'Análise indisponível.' }, 502);
    if (!await currentSource(input.data)) return changed();
    return reply({ data });
  } catch {
    return reply({ error: 'Não foi possível consultar a conversa.' }, 500);
  }
}
