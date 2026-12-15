-- Resumo por etapa e cursor de retomada. Execuções antigas permanecem legíveis.
ALTER TABLE app_ingest_runs ADD COLUMN IF NOT EXISTS progress jsonb NOT NULL DEFAULT '{}'::jsonb;
