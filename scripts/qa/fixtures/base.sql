-- Contrato mínimo para o banco efêmero de QA. Sem dados de usuários, extensões ou credenciais.
CREATE TABLE meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, transcription text NOT NULL,
  transcription_length integer, meeting_date date, participants jsonb DEFAULT '[]',
  source text DEFAULT 'zapier', status text DEFAULT 'received', metadata jsonb DEFAULT '{}',
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), meeting_id uuid NOT NULL REFERENCES meetings ON DELETE CASCADE,
  summary_text text NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE VIEW conversations AS
SELECT m.id, m.title, m.meeting_date AS date, m.metadata->>'duration' AS duration,
 COALESCE(m.metadata->>'type','reuniao') AS type,
 CASE m.status WHEN 'received' THEN 'pendente' WHEN 'processing' THEN 'processando'
 WHEN 'error' THEN 'erro' ELSE 'processado' END AS status,
 m.transcription, s.summary_text AS summary, m.metadata->>'topics' AS topics,
 COALESCE(m.metadata->>'participants',m.participants::text) AS participants, m.metadata->>'tags' AS tags,
 CASE WHEN m.source IN ('legacy','upload') THEN m.source ELSE 'plaud' END AS source,
 COALESCE(m.metadata->>'plaud_file_id',m.metadata->>'source_file_id') AS source_file_id,
 m.created_at, m.updated_at
FROM meetings m LEFT JOIN LATERAL (
  SELECT summary_text FROM summaries WHERE meeting_id=m.id ORDER BY created_at DESC LIMIT 1
) s ON true;
CREATE FUNCTION qa_publish() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE meta jsonb; state text;
BEGIN
  IF TG_OP='DELETE' THEN DELETE FROM meetings WHERE id=OLD.id; RETURN OLD; END IF;
  meta := jsonb_strip_nulls(jsonb_build_object('type',NEW.type,'tags',NEW.tags,'duration',NEW.duration,
    'topics',NEW.topics,'participants',NEW.participants,
    CASE WHEN NEW.source='plaud' THEN 'plaud_file_id' ELSE 'source_file_id' END, NEW.source_file_id));
  state := CASE NEW.status WHEN 'processado' THEN 'summarized' WHEN 'processando' THEN 'processing'
    WHEN 'erro' THEN 'error' ELSE 'received' END;
  IF TG_OP='INSERT' THEN
    INSERT INTO meetings(id,title,transcription,transcription_length,meeting_date,source,status,metadata)
    VALUES(NEW.id,NEW.title,coalesce(NEW.transcription,''),length(NEW.transcription),NEW.date,NEW.source,state,meta);
  ELSE
    UPDATE meetings SET title=NEW.title,source=NEW.source,status=state,transcription=NEW.transcription,
      transcription_length=length(NEW.transcription),meeting_date=NEW.date,metadata=metadata||meta,updated_at=now()
    WHERE id=OLD.id;
  END IF;
  IF NEW.summary IS NOT NULL AND (TG_OP='INSERT' OR NEW.summary IS DISTINCT FROM OLD.summary) THEN
    UPDATE summaries SET summary_text=NEW.summary WHERE id=(
      SELECT id FROM summaries WHERE meeting_id=NEW.id ORDER BY created_at DESC LIMIT 1);
    IF NOT FOUND THEN INSERT INTO summaries(meeting_id,summary_text) VALUES(NEW.id,NEW.summary); END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER write_view INSTEAD OF INSERT OR UPDATE OR DELETE ON conversations FOR EACH ROW EXECUTE FUNCTION qa_publish();

CREATE TABLE app_opportunities (
 id text PRIMARY KEY, conversation_id uuid, title text NOT NULL, pain text NOT NULL, context text,
 score real NOT NULL, type text NOT NULL, status text NOT NULL DEFAULT 'nova', notes text, tags text,
 created_at timestamptz NOT NULL DEFAULT now(), subtype text, generated_idea text
);
CREATE TABLE app_opportunity_sources (
 id text PRIMARY KEY, opportunity_id text REFERENCES app_opportunities ON DELETE CASCADE, conversation_id text,
 excerpt text, created_at timestamptz DEFAULT now(), UNIQUE(opportunity_id,conversation_id)
);
CREATE TABLE app_contents (
 id text PRIMARY KEY, title text NOT NULL, platform text NOT NULL, theme text NOT NULL, outline text,
 mention_count int NOT NULL DEFAULT 1, relevance_score real NOT NULL, status text NOT NULL DEFAULT 'sugerido',
 notes text, created_at timestamptz NOT NULL DEFAULT now(), kind text NOT NULL DEFAULT 'pauta', draft text
);
CREATE TABLE app_content_sources (
 id text PRIMARY KEY, content_id text REFERENCES app_contents ON DELETE CASCADE, conversation_id uuid, excerpt text
);
CREATE TABLE app_ingest_runs (
 id text PRIMARY KEY, trigger text NOT NULL, started_at timestamptz DEFAULT now(), finished_at timestamptz, ok boolean,
 total int DEFAULT 0, created int DEFAULT 0, updated int DEFAULT 0, skipped int DEFAULT 0, processed int DEFAULT 0,
 process_failed int DEFAULT 0, errors jsonb DEFAULT '[]', error_message text
);
CREATE TABLE app_plaud_tokens (
 id text PRIMARY KEY DEFAULT 'default', access_token text NOT NULL DEFAULT '', refresh_token text NOT NULL,
 token_type text DEFAULT 'Bearer', expires_at timestamptz, updated_at timestamptz DEFAULT now()
);
CREATE TABLE app_projects (
 id text PRIMARY KEY, title text NOT NULL, description text, status text NOT NULL DEFAULT 'ativo',
 source_type text, source_id text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app_project_columns (
 id text PRIMARY KEY, project_id text NOT NULL REFERENCES app_projects ON DELETE CASCADE,
 name text NOT NULL, position real NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE app_project_tasks (
 id text PRIMARY KEY, project_id text NOT NULL REFERENCES app_projects ON DELETE CASCADE,
 column_id text NOT NULL REFERENCES app_project_columns ON DELETE CASCADE, title text NOT NULL, detail text,
 kind text NOT NULL DEFAULT 'manual', position real NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE app_user_profile (
 id text PRIMARY KEY, name text DEFAULT '', email text DEFAULT '', bio text, updated_at timestamptz DEFAULT now()
);
