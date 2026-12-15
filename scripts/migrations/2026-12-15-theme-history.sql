-- Histórico aditivo de vínculos. Sem transcrições, notas ou conteúdo de clientes.
CREATE TABLE IF NOT EXISTS app_theme_changes (
  id uuid PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  links jsonb NOT NULL CHECK (jsonb_typeof(links) = 'array' AND jsonb_array_length(links) > 0)
);
ALTER TABLE app_theme_changes ENABLE ROW LEVEL SECURITY;

-- Registra apenas a consulta genérica aprovada no catálogo. Leituras anteriores
-- permanecem sem termo conhecido e são tratadas como históricas.
ALTER TABLE app_business_themes ADD COLUMN IF NOT EXISTS market_query text;
