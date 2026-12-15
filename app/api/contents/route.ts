import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import type { ContentCard } from '@/lib/presentation/content-card';
import { enrichWithConversation } from '@/lib/presentation/conversation-enrichment';
import { collectionPagination, collectionSearch, collectionValues, foldedSearchSql, statusCounts } from '@/lib/collection-query';
import { contentIsEligibleSql, miningEligibleSql } from '@/lib/conversations/classification';

// Fonte local: app_contents (1 linha por conteúdo). A conversa de origem vive em
// app_content_sources (N por conteúdo); pegamos a 1ª via LEFT JOIN LATERAL para
// alimentar o conversationId que o enrichWithConversation precisa.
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

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const { limit, offset } = collectionPagination(searchParams);
    const status = searchParams.get('status');
    const platforms = collectionValues(searchParams, 'platform');
    const search = searchParams.get('search')?.trim();
    const filters: string[] = [contentIsEligibleSql('c')];
    const values: unknown[] = [];

    if (platforms.length) {
      values.push(platforms);
      filters.push(`c.platform = ANY($${values.length}::text[])`);
    }
    if (search) {
      values.push(collectionSearch(search));
      filters.push(
        `(${['c.title', 'c.theme', 'c.outline', 'c.subtype'].map((column) => `${foldedSearchSql(column)} LIKE $${values.length}`).join(' OR ')})`
      );
    }
    if (searchParams.get('interesting') === 'true') {
      filters.push("EXISTS (SELECT 1 FROM app_idea_enrichment e WHERE e.source_type = 'content' AND e.source_id::text = c.id::text AND e.interesting = true)");
    }
    const baseWhere = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const baseValues = [...values];
    if (status) {
      values.push(status);
      filters.push(`c.status = $${values.length}`);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

    const [res, count, counts, formats] = await Promise.all([
      pool.query<AppContentRow>(
      `SELECT c.id, c.title, c.theme, c.platform, c.subtype, c.outline, c.draft,
              c.editorial_version, c.approved_draft, c.approved_version,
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
        ${where}
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset]
      ),
      pool.query<{ total: string }>(`SELECT COUNT(*) AS total FROM app_contents c ${where}`, values),
      pool.query<{ status: string; total: string }>(`SELECT c.status, COUNT(*) AS total FROM app_contents c ${baseWhere} GROUP BY c.status`, baseValues),
      pool.query<{ platform: string }>('SELECT DISTINCT platform FROM app_contents ORDER BY platform'),
    ]);

    const cards = await enrichWithConversation(
      res.rows.map<ContentCard>((r) => ({
        id: r.id,
        title: r.title,
        platform: r.platform,
        subtype: r.subtype,
        theme: r.theme,
        outline: r.outline,
        draft: r.draft ?? null,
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
      }))
    );

    return NextResponse.json({ data: cards, total: Number(count.rows[0]?.total ?? 0), counts: statusCounts(counts.rows), platforms: formats.rows.map((row) => row.platform), limit, offset });
  } catch {
    console.error('Falha ao listar conteúdos');
    return NextResponse.json({ error: 'Failed to fetch contents' }, { status: 500 });
  }
}
