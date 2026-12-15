import { qualificationEnabled } from '@/lib/qualification/query';
import { opportunityFilters } from '@/lib/business-themes/opportunity-filters';
import { miningEligibleSql } from '@/lib/conversations/classification';

/** A ordenação e a contagem usam todos os elegíveis antes da paginação dos cartões. */
export const THEME_ORDER = "(status = 'priorizado') DESC, weight DESC, conversations DESC, opportunities DESC NULLS LAST, name, id";

export function themeBoardQuery(params = new URLSearchParams(), mode: 'full' | 'summary' | 'rank' = 'full') {
  const summary = mode !== 'full';
  const { where, values } = opportunityFilters(params);
  const sql = `WITH membros AS (
    SELECT m.theme_id, m.opportunity_id, o.conversation_id, o.score, o.priority, o.created_at
      FROM app_business_theme_members m
      JOIN app_opportunities o ON o.id = m.opportunity_id
      ${where} AND o.status IS DISTINCT FROM 'descartada'
  ), origens AS (
    SELECT m.theme_id, s.conversation_id FROM membros m
      JOIN app_opportunity_sources s ON s.opportunity_id = m.opportunity_id
    UNION ALL
    SELECT m.theme_id, m.conversation_id::text FROM membros m
     WHERE m.conversation_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app_opportunity_sources s WHERE s.opportunity_id=m.opportunity_id
     )
  ), conversas AS (
    SELECT DISTINCT m.theme_id, c.id, c.title, c.date
      FROM origens m
      JOIN conversations c ON c.id::text = m.conversation_id
     WHERE c.status = 'processado' AND ${miningEligibleSql('c.type')}
  ), negocios AS (
    SELECT theme_id, count(*)::int AS opportunities, avg(score) AS average_score
      ${summary ? '' : `, array_agg(opportunity_id ORDER BY
        CASE priority WHEN 'alta' THEN 1 WHEN 'media' THEN 2 WHEN 'baixa' THEN 3 ELSE 4 END,
        ${qualificationEnabled() ? 'created_at DESC' : 'score DESC NULLS LAST'}, opportunity_id) AS ids`}
      FROM membros GROUP BY theme_id
  ), fontes AS (
    SELECT theme_id, count(*)::int AS conversations
      ${summary ? '' : ', array_agg(title ORDER BY date DESC NULLS LAST, id) AS titles'}
      FROM conversas GROUP BY theme_id
  )
  SELECT * FROM (SELECT t.id, t.name, t.rationale, t.status,
         t.updated_at::text AS updated_at, n.opportunities,
         COALESCE(f.conversations, 0) AS conversations,
         ${qualificationEnabled() ? '' : 'COALESCE(n.average_score, 0) * '}COALESCE(f.conversations, 0) AS weight
         ${summary ? '' : `, t.notes,
         t.first_seen_at::text AS first_seen_at, t.last_seen_at::text AS last_seen_at,
         t.market_saturation, t.market_big_players, t.market_content_only,
         t.market_scanned_at::text AS market_scanned_at, t.market_sources, t.market_confidence, t.market_query,
         COALESCE(n.ids, '{}') AS opportunity_ids,
         COALESCE(f.conversations, 0) AS conversation_count,
         COALESCE(f.titles, '{}') AS conversation_titles`}
    FROM app_business_themes t
    LEFT JOIN negocios n ON n.theme_id = t.id
    LEFT JOIN fontes f ON f.theme_id = t.id
    ${summary
      ? "WHERE t.status <> 'arquivado' AND n.opportunities > 0"
      : `WHERE n.opportunities > 0 OR t.status = 'arquivado' OR
         (NOT EXISTS (SELECT 1 FROM app_business_theme_members m WHERE m.theme_id = t.id)
          AND (t.status = 'priorizado' OR t.notes IS NOT NULL))`}
  ) AS theme_scores
   ${mode === 'rank' ? '' : `ORDER BY ${THEME_ORDER}`}
   ${mode === 'summary' ? 'LIMIT 4' : ''}`;
  return { sql, values };
}
