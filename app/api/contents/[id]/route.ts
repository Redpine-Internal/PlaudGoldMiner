import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import type { ContentCard } from '@/lib/presentation/content-card';
import { enrichWithConversation } from '@/lib/presentation/conversation-enrichment';
import { contentIsEligibleSql, miningEligibleSql } from '@/lib/conversations/classification';

// Fonte local: app_contents. A conversa de origem vem da 1ª app_content_sources.
interface AppContentRow {
  id: string;
  title: string;
  platform: string;
  subtype: string | null;
  theme: string;
  outline: string;
  draft: string | null;
  editorial_version: number;
  approved_draft: string | null;
  approved_version: number | null;
  mention_count: number;
  relevance_score: number;
  relevance_scale: number | null;
  status: string;
  notes: string | null;
  conversation_id: string | null;
  created_at: string;
}

function toCard(r: AppContentRow): ContentCard & { draft: string | null; version: number; approvedDraft: string | null; approvedVersion: number | null; relevanceScale: number | null } {
  return {
    id: r.id,
    title: r.title,
    platform: r.platform,
    subtype: r.subtype,
    theme: r.theme,
    outline: r.outline,
    draft: r.draft,
    version: r.editorial_version,
    approvedDraft: r.approved_draft,
    approvedVersion: r.approved_version,
    mentionCount: r.mention_count,
    relevanceScore: r.relevance_score,
    relevanceScale: r.relevance_scale,
    status: r.status,
    notes: r.notes,
    conversationId: r.conversation_id,
    createdAt: r.created_at,
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const res = await pool.query<AppContentRow>(
      `SELECT c.id, c.title, c.theme, c.platform, c.subtype, c.outline,
              c.draft, c.editorial_version, c.approved_draft, c.approved_version,
              src.mention_count, c.relevance_score, c.relevance_scale, c.status, c.notes, c.created_at,
              src.conversation_id
         FROM app_contents c
         LEFT JOIN LATERAL (
           SELECT (array_agg(content_source.conversation_id ORDER BY content_source.id))[1] AS conversation_id,
                  count(DISTINCT content_source.conversation_id)::integer AS mention_count
             FROM app_content_sources content_source
             JOIN conversations source_conversation
               ON source_conversation.id::text = content_source.conversation_id::text
            WHERE content_source.content_id = c.id
              AND ${miningEligibleSql('source_conversation.type')}
              AND content_source.excerpt ~ '[^[:space:]]'
         ) src ON true
        WHERE c.id = $1
          AND ${contentIsEligibleSql('c')}
        LIMIT 1`,
      [id]
    );
    if (res.rowCount === 0) {
      return NextResponse.json({ error: 'Content not found' }, { status: 404 });
    }
    const [card] = await enrichWithConversation(
      res.rows.map(toCard)
    );
    return NextResponse.json({ data: card });
  } catch {
    console.error('Falha ao buscar conteúdo');
    return NextResponse.json({ error: 'Failed to fetch content' }, { status: 500 });
  }
}

const ALLOWED_STATUS = new Set([
  'sugerido', 'rascunho', 'em_revisao', 'aprovado', 'publicado', 'descartado',
  // legado (linhas antigas / compat UI)
  'producao',
]);

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const draft = typeof body?.draft === 'string';
    const notes = typeof body?.notes === 'string' || body?.notes === null;
    const status = body?.status;
    if ((status !== undefined && !ALLOWED_STATUS.has(status)) || (!notes && !draft && !status)
        || (draft && status && status !== 'rascunho')) {
      return NextResponse.json({ error: 'Alteração editorial inválida.' }, { status: 400 });
    }
    if (!Number.isSafeInteger(body?.expectedVersion) || body.expectedVersion < 0) {
      return NextResponse.json({ error: 'Atualize o conteúdo antes de salvar.' }, { status: 428 });
    }

    // A mesma revisão protege o editor, o modal e a aprovação. A publicação
    // humana anterior permanece disponível ao iniciar uma nova versão.
    const result = await pool.query<AppContentRow>(
      `UPDATE app_contents AS c SET
         draft = CASE WHEN $3 THEN $4 ELSE c.draft END,
         kind = CASE WHEN $3 THEN 'artigo_completo' ELSE c.kind END,
         notes = CASE WHEN $5 THEN $6 ELSE c.notes END,
         status = CASE WHEN $3 THEN 'rascunho' ELSE COALESCE($7, c.status) END,
         approved_draft = CASE
           WHEN $7 IN ('aprovado','publicado') THEN c.draft
           WHEN c.status IN ('aprovado','publicado') THEN COALESCE(c.approved_draft,c.draft)
           ELSE c.approved_draft END,
         approved_version = CASE
           WHEN $7 IN ('aprovado','publicado') THEN c.editorial_version + 1
           WHEN c.status IN ('aprovado','publicado') THEN COALESCE(c.approved_version,c.editorial_version)
           ELSE c.approved_version END,
         editorial_version = c.editorial_version + 1
       WHERE c.id = $1 AND c.editorial_version = $2
         AND ${contentIsEligibleSql('c')}
         AND (NOT $3 OR c.status NOT IN ('aprovado','publicado') OR $8)
         AND ($7::text IS NULL OR $7 NOT IN ('aprovado','publicado','em_revisao')
              OR c.draft ~ '[^[:space:]]')
         AND ($7 IS DISTINCT FROM 'publicado' OR c.status = 'aprovado')
       RETURNING c.id, c.title, c.platform, c.subtype, c.theme, c.outline, c.draft,
                 c.editorial_version, c.approved_draft, c.approved_version,
                 (SELECT count(DISTINCT s.conversation_id)::integer FROM app_content_sources s
                   JOIN conversations source ON source.id = s.conversation_id
                   WHERE s.content_id = c.id AND ${miningEligibleSql('source.type')}
                   AND s.excerpt ~ '[^[:space:]]') AS mention_count,
                 c.relevance_score, c.relevance_scale, c.status, c.notes, c.created_at,
                 (SELECT s.conversation_id FROM app_content_sources s
                   JOIN conversations source ON source.id = s.conversation_id
                   WHERE s.content_id = c.id AND ${miningEligibleSql('source.type')}
                   AND s.excerpt ~ '[^[:space:]]' ORDER BY s.id LIMIT 1) AS conversation_id`,
      [id, body.expectedVersion, draft, draft ? body.draft : null, notes,
        notes ? body.notes : null, status ?? null, body.newDraft === true]
    );
    if (!result.rowCount) {
      const current = await pool.query(
        `SELECT id FROM app_contents c WHERE id=$1 AND ${contentIsEligibleSql('c')}`, [id]);
      if (!current.rowCount) return NextResponse.json({ error: 'Conteúdo não encontrado.' }, { status: 404 });
      return NextResponse.json({
        error: 'A versão ou o estado mudou. Copie suas alterações e atualize antes de continuar. A aprovação exige texto.',
      }, { status: 409 });
    }
    return NextResponse.json({ data: toCard(result.rows[0]) });
  } catch {
    console.error('Falha ao salvar a versão editorial');
    return NextResponse.json({ error: 'Não foi possível salvar o conteúdo.' }, { status: 500 });
  }
}
