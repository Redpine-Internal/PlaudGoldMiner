-- Sem inferência para o legado. 1 ponto pode representar 1% ou 100%.
ALTER TABLE app_contents ADD COLUMN IF NOT EXISTS relevance_scale integer
  CHECK (relevance_scale IN (1,100));
