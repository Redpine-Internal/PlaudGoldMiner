import { miningEligibleSql, opportunityHasEligibleSourceSql } from '@/lib/conversations/classification';
import { SPEAKER_SIDES_VERSION } from '@/lib/conversations/speaker-sides-store';

export const qualificationEnabled = () => process.env.COMMERCIAL_QUALIFICATION_ENABLED === 'true';

// Uma fonte por decisão. A conversa direta elegível tem precedência. Na ausência
// dela, usar a fonte mais recente. Nunca combinar dor e intenção de clientes distintos.
export function qualificationSource(alias: string) {
  // Primeiro limitar as fontes pelos IDs. Sem esse limite o PostgreSQL pode
  // ler todas as transcrições por oportunidade para avaliar length(trim(...)).
  // Um vínculo legado inválido não deve quebrar a lista nem ganhar precedência.
  return `WITH candidates AS MATERIALIZED (
      SELECT c.id, c.title, c.transcription, c.type, c.date
        FROM (
          SELECT ${alias}.conversation_id AS source_id
          UNION
          SELECT CASE WHEN s.conversation_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                      THEN s.conversation_id::uuid END
            FROM app_opportunity_sources s WHERE s.opportunity_id=${alias}.id
        ) linked
        JOIN conversations c ON c.id=linked.source_id
       WHERE ${miningEligibleSql('c.type')}
    ), chosen AS (
      SELECT * FROM candidates
       WHERE length(trim(transcription))>0
       ORDER BY (id=${alias}.conversation_id) DESC NULLS LAST, date DESC NULLS LAST, id LIMIT 1
    )
    SELECT c.id, c.title, c.transcription, evidence.excerpt, m.metadata->'speaker_sides' AS sides,
      m.metadata->>'speaker_sides_revision'=md5(c.transcription) AS verified,
      md5(jsonb_build_array('fr12-7', ${SPEAKER_SIDES_VERSION}, ${alias}.title, ${alias}.pain,
        c.id, c.type, md5(c.transcription), md5(evidence.excerpt), m.metadata->'speaker_sides',
        m.metadata->>'speaker_sides_revision')::text) AS revision
    FROM chosen c JOIN meetings m ON m.id=c.id
    LEFT JOIN app_opportunity_sources evidence ON evidence.opportunity_id=${alias}.id
      AND evidence.conversation_id=c.id::text`;
}

// A verificação só lê a fonte quando há avaliação persistida para a oportunidade.
// O alias vem unicamente do código. A versão anterior funciona sem a migração.
export function qualificationSql(alias = 'o') {
  if (!qualificationEnabled()) return 'NULL::jsonb';
  return `(SELECT jsonb_build_object('category', q.category, 'attribution', q.attribution,
            'meetingId', q.meeting_id) || CASE
              WHEN q.evidence->'spans' ? 'C2' THEN jsonb_build_object(
                'proposalMention', true, 'request', true, 'requestLinked',
                COALESCE(q.evidence->'requestLinked' = 'true'::jsonb, false))
              WHEN q.evidence->'spans' ? 'N1' THEN '{"proposalMention":true}'::jsonb
              ELSE '{}'::jsonb END
    FROM app_opportunity_qualifications q
   WHERE q.opportunity_id=${alias}.id
     AND q.revision=(SELECT src.revision FROM (${qualificationSource(alias)}) src))`;
}

export function inPipelineSql(alias: string) {
  return qualificationEnabled()
    ? `(${qualificationSql(alias)}->>'category') IS DISTINCT FROM 'exposicao'`
    : 'TRUE';
}

export function eligibleOpportunitySql(alias: string) {
  return `(${opportunityHasEligibleSourceSql(alias)} AND ${inPipelineSql(alias)})`;
}
