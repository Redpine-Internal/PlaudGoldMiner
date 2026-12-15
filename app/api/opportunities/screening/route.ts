import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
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
    // NULL = sem vínculo, false = apenas descartadas, true = ao menos uma ativa.
    // Agregar antes da paginação evita repetir reuniões com múltiplas origens.
    const { rows } = await pool.query<Source>(`
      WITH links AS (
        SELECT conversation_id::text AS meeting, status FROM app_opportunities
        UNION ALL
        SELECT s.conversation_id, o.status FROM app_opportunity_sources s
        JOIN app_opportunities o ON o.id = s.opportunity_id
      ), linked AS (
        SELECT meeting, bool_or(status IS DISTINCT FROM 'descartada') AS active
        FROM links WHERE meeting IS NOT NULL GROUP BY meeting
      )
      SELECT c.id, c.date::text AS date, c.title, c.transcription, l.active IS TRUE AS linked
      FROM conversations c LEFT JOIN linked l ON l.meeting = c.id::text
      WHERE c.status = 'processado' AND c.transcription ~ '[^[:space:]]'
        AND ${miningEligibleSql('c.type')}
        AND (l.active IS NULL OR ($1::boolean AND l.active))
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
    return reply({ data, scanned: page.length, nextCursor });
  } catch {
    return reply({ error: 'Não foi possível consultar as conversas.' }, 500);
  }
}
