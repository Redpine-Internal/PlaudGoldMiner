-- FR-12. Sem reclassificação em massa ou alteração de status comercial.
CREATE TABLE IF NOT EXISTS app_opportunity_qualifications (
  opportunity_id text PRIMARY KEY REFERENCES app_opportunities(id) ON DELETE CASCADE,
  meeting_id uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  revision text NOT NULL,
  category text NOT NULL CHECK (category IN ('exposicao','sem_atribuicao','mencao',
    'intencao_com_gatilho','intencao','dor_profunda_com_gatilho','dor_profunda','dor')),
  attribution text NOT NULL CHECK (attribution IN ('marcado','inferido','ausente')),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  evaluated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app_opportunity_qualifications ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS app_opportunity_qualifications_meeting_idx
  ON app_opportunity_qualifications(meeting_id);
