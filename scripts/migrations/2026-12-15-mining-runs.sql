-- Aplicar antes dos novos escritores. Sem texto de reuniões ou resposta do modelo.
-- A reserva expira se o processo cair. O recibo só existe após publicação completa.
CREATE TABLE IF NOT EXISTS app_mining_runs (
  run_key text PRIMARY KEY,
  owner_id uuid,
  expires_at timestamptz,
  receipt jsonb,
  CHECK ((owner_id IS NOT NULL AND expires_at IS NOT NULL AND receipt IS NULL)
      OR (owner_id IS NULL AND expires_at IS NULL AND receipt IS NOT NULL))
);
ALTER TABLE app_mining_runs ENABLE ROW LEVEL SECURITY;
