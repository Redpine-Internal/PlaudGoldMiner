-- Manter textos legados para comparação explícita. Nenhuma substituição em massa.
ALTER TABLE app_contents
  ADD COLUMN IF NOT EXISTS editorial_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS approved_draft text,
  ADD COLUMN IF NOT EXISTS approved_version integer;
ALTER TABLE app_idea_enrichment
  ADD COLUMN IF NOT EXISTS edit_version integer NOT NULL DEFAULT 0;
ALTER TABLE app_idea_enrichment_reference
  ADD COLUMN IF NOT EXISTS storage_state text NOT NULL DEFAULT 'ready'
    CHECK (storage_state IN ('pending', 'ready', 'removing'));

-- Um recibo por combinação de ação e contexto. Sem notas ou respostas do modelo.
CREATE TABLE IF NOT EXISTS app_project_generations (
  run_key text PRIMARY KEY,
  project_id text NOT NULL REFERENCES app_projects(id) ON DELETE CASCADE,
  task_ids text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app_project_generations ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS app_project_generations_project_idx ON app_project_generations(project_id);
