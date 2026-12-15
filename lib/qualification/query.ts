import { miningEligibleSql, opportunityHasEligibleSourceSql } from '@/lib/conversations/classification';
import { SPEAKER_SIDES_VERSION } from '@/lib/conversations/speaker-sides-store';

export const qualificationEnabled = () => process.env.COMMERCIAL_QUALIFICATION_ENABLED === 'true';

// Uma fonte por decisão. A conversa direta elegível tem precedência. Na ausência
// dela, usar a fonte mais recente. Nunca combinar dor e intenção de clientes distintos.
export function qualificationSource(alias: string) {
  return `SELECT c.id, c.title, c.transcription, m.metadata->'speaker_sides' AS sides,
      m.metadata->>'speaker_sides_revision'=md5(c.transcription) AS verified,
      md5(jsonb_build_array('fr12-5', ${SPEAKER_SIDES_VERSION}, ${alias}.title, ${alias}.pain,
        c.id, c.type, md5(c.transcription), m.metadata->'speaker_sides',
        m.metadata->>'speaker_sides_revision')::text) AS revision
    FROM conversations c JOIN meetings m ON m.id=c.id
   WHERE (c.id=${alias}.conversation_id OR EXISTS (
     SELECT 1 FROM app_opportunity_sources s WHERE s.opportunity_id=${alias}.id
       AND s.conversation_id=c.id::text))
     AND ${miningEligibleSql('c.type')} AND length(trim(c.transcription))>0
   ORDER BY (c.id=${alias}.conversation_id) DESC NULLS LAST, c.date DESC NULLS LAST, c.id LIMIT 1`;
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
