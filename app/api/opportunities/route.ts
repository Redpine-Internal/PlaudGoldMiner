import { qualificationEnabled, qualificationSql } from '@/lib/qualification/query';
import { THEME_ORDER, themeBoardQuery } from '@/lib/business-themes/board-query';
import { opportunityFilters } from '@/lib/business-themes/opportunity-filters';
import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { enrichWithConversation } from '@/lib/presentation/conversation-enrichment';
import { collectionPagination, statusCounts } from '@/lib/collection-query';
import { miningEligibleSql } from '@/lib/conversations/classification';

// Linha de app_opportunities (tabela local; 1 linha por oportunidade).
// Casa 1:1 com OpportunityCard — sem achatamento jsonb.
interface AppOpportunityRow {
  id: string;
  conversation_id: string | null;
  title: string;
  pain: string;
  context: string | null;
  score: number;
  qualification: unknown;
  type: string;
  subtype: string | null;
  generated_idea: string | null;
  status: string;
  notes: string | null;
  created_at: string;
  /** Quantas conversas sustentam a oportunidade — a recorrência é o critério. */
  source_count: number;
  /** 'alta' | 'media' | 'baixa'; null quando não foi priorizada. */
  priority: string | null;
  /** Tema a que o negócio pertence; null enquanto não foi agrupado. */
  theme_id: string | null;
  theme_name: string | null;
}

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const { limit, offset } = collectionPagination(searchParams);
    const { baseWhere, baseValues, where, values } = opportunityFilters(searchParams);

    const byTheme = searchParams.get('view') === 'tema';
    const ranks = byTheme ? `WITH ranked AS (
      SELECT id, row_number() OVER (ORDER BY ${THEME_ORDER}) AS position
        FROM (${themeBoardQuery(searchParams, 'rank').sql}) scores
    )` : '';
    const [res, count, counts] = await Promise.all([
      pool.query<AppOpportunityRow>(
      `${ranks} SELECT o.id, o.conversation_id, o.title, o.pain, o.context, o.score, o.type, o.subtype,
              ${qualificationSql()} AS qualification, o.generated_idea, o.status, o.notes, o.created_at, o.priority,
              (SELECT count(*)::int
                 FROM app_opportunity_sources s
                 JOIN conversations source_conversation
                   ON source_conversation.id::text = s.conversation_id::text
                WHERE s.opportunity_id = o.id
                  AND ${miningEligibleSql('source_conversation.type')}) AS source_count,
              m.theme_id, t.name AS theme_name
         FROM app_opportunities o
         LEFT JOIN app_business_theme_members m ON m.opportunity_id = o.id
         LEFT JOIN app_business_themes t ON t.id = m.theme_id
         ${byTheme ? "LEFT JOIN ranked r ON r.id = t.id AND o.status IS DISTINCT FROM 'descartada'" : ''}
        ${where}
        ORDER BY ${byTheme ? `r.position ASC NULLS LAST,
          CASE o.priority WHEN 'alta' THEN 1 WHEN 'media' THEN 2 WHEN 'baixa' THEN 3 ELSE 4 END,
          ${qualificationEnabled() ? 'o.created_at DESC' : 'o.score DESC NULLS LAST'}, o.id` : 'o.created_at DESC, o.id DESC'}
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset]
      ),
      pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total FROM app_opportunities o ${where}`,
        values
      ),
      pool.query<{ status: string; total: string }>(`SELECT o.status, COUNT(*) AS total FROM app_opportunities o ${baseWhere} GROUP BY o.status`, baseValues),
    ]);

    const cards = await enrichWithConversation(
      res.rows.map((r) => ({
        id: r.id,
        title: r.title,
        pain: r.pain,
        context: r.context,
        score: r.score,
        qualification: qualificationEnabled() ? r.qualification : undefined,
        type: r.type,
        subtype: r.subtype ?? null,
        generatedIdea: r.generated_idea,
        status: r.status,
        notes: r.notes,
        createdAt: r.created_at,
        conversationId: r.conversation_id,
        sourceCount: r.source_count,
        priority: r.priority ?? null,
        themeId: r.theme_id ?? null,
        themeName: r.theme_name ?? null,
      }))
    );

    return NextResponse.json({ data: cards, qualificationEnabled: qualificationEnabled(), total: Number(count.rows[0]?.total ?? 0), counts: statusCounts(counts.rows), limit, offset });
  } catch {
    console.error('Error fetching opportunities');
    return NextResponse.json({ error: 'Failed to fetch opportunities' }, { status: 500 });
  }
}
