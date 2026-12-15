import { createHash } from 'node:crypto';
import { revision } from '@/lib/ai/mining-run';
import { pool } from '@/lib/db';
import { getFileContent, type ArtifactState, type PlaudFile } from '@/lib/plaud/client';
import { normalizePlaudFileId } from '@/lib/conversations/identity';
import { detectPresentation } from '@/lib/conversations/presentation-detector';

export { normalizePlaudFileId } from '@/lib/conversations/identity';

export type IngestOutcome = 'created' | 'updated' | 'skipped';
export type Artifact = keyof ArtifactState;
type Checksums = Partial<Record<Artifact, string>>;

export interface IngestResult {
  fileId: string;
  meetingId: string;
  outcome: IngestOutcome;
  reason?: string;
  unavailable?: Artifact[];
  recovered?: Artifact[];
  preserved?: Artifact[];
}

export interface PlaudFileStageResult extends IngestResult {
  needsContent: boolean;
  refresh?: boolean;
  retry?: ArtifactState;
  listedVersion?: string;
}

export interface IngestDeps {
  getFileContent?: typeof getFileContent;
  allowCreate?: boolean;
  stage?: PlaudFileStageResult;
}

interface PlaudSync {
  states: ArtifactState;
  hashes: Checksums;
  checkedAt: number;
  version?: string;
  failures: number;
}

export interface StageRow {
  id: string;
  title: string;
  meeting_date: string | null;
  duration: string | null;
  has_transcription: boolean;
  header_hash: string | null;
  sync: PlaudSync | null;
}

export const stageProjection = `m.id, m.title, m.meeting_date::text AS meeting_date,
  m.metadata->>'duration' AS duration, m.metadata->>'plaud_header_hash' AS header_hash,
  m.metadata->'plaud_sync' AS sync, m.transcription ~ '[^[:space:]]' AS has_transcription`;

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function header(file: PlaudFile) {
  const title = file.name || 'Conversa do Plaud';
  const date = [file.start_at, file.created_at].map(value => new Date(value))
    .find(value => !isNaN(value.getTime()))?.toISOString().slice(0, 10) ?? null;
  const duration = file.duration ?? null;
  return { title, date, duration, hash: digest([title, date, String(duration ?? '')]) };
}

/** Sem prova da última importação, o cabeçalho existente pertence ao operador. */
function canUpdateHeader(file: PlaudFile, row: StageRow) {
  return row.header_hash && row.header_hash !== header(file).hash &&
    row.header_hash === digest([row.title, row.meeting_date, String(row.duration ?? '')]);
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** O inventário permite pular gravações conhecidas sem abrir uma transação por item. */
export function planExisting(file: PlaudFile, row: StageRow): PlaudFileStageResult | null {
  if (canUpdateHeader(file, row)) return null;
  const last = row.sync;
  const age = last ? Date.now() - last.checkedAt : Infinity;
  const modified = Boolean(last && file.updated_at && file.updated_at !== last.version);
  const retry = Boolean(last?.failures && last.failures < 3);
  const refresh = !modified && !retry && row.has_transcription;
  // Uma transcrição removida pelo operador é uma edição. Reconfira só na revisão periódica.
  const cleared = !row.has_transcription && last?.hashes.transcript && !modified && !retry;
  const coolingDown = Boolean(last && last.failures >= 3 && age < WEEK_MS && !modified);
  return {
    fileId: file.id, meetingId: row.id, outcome: 'skipped',
    reason: row.has_transcription ? undefined : 'aguardando transcrição do Plaud',
    needsContent: !coolingDown && ((!refresh && !cleared) || age >= WEEK_MS),
    refresh, listedVersion: file.updated_at,
    retry: retry && !modified && row.has_transcription ? last?.states : undefined,
  };
}

/** Cadastra o identificador sob o mesmo bloqueio da análise manual. */
export async function stagePlaudFile(
  file: PlaudFile,
  { allowCreate = true }: { allowCreate?: boolean } = {}
): Promise<PlaudFileStageResult> {
  const { title, date, duration, hash } = header(file);
  const key = normalizePlaudFileId(file.id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 42))`, [key]);
    const existing = await client.query<StageRow>(
      `SELECT ${stageProjection}
         FROM meetings m
        WHERE m.source IN ('plaud','plaud-mcp') AND regexp_replace(m.metadata->>'plaud_file_id', '^of_', '') = $1
        LIMIT 2 FOR UPDATE`,
      [key]
    );
    if (existing.rows.length > 1) throw new Error('Mais de uma gravação corresponde à chave do Plaud.');
    if (!existing.rows.length) {
      if (!allowCreate) throw new Error('Gravação não encontrada após a conferência do acervo.');
      const inserted = await client.query(
        `INSERT INTO meetings
           (title, transcription, transcription_length, meeting_date, participants,
            source, status, metadata)
         VALUES ($1,'',0,$2,'[]'::jsonb,'plaud','received',
            jsonb_strip_nulls(jsonb_build_object(
              'plaud_file_id',$3::text,'duration',$4::numeric,'type','nao_classificado',
              'plaud_transcription_status','pending','plaud_header_hash',$5::text,
              'plaud_raw_file_id',$6::text)))
         RETURNING id`,
        [title, date, key, duration, hash, file.id]
      );
      await client.query('COMMIT');
      return {
        fileId: file.id, meetingId: inserted.rows[0].id as string, outcome: 'created',
        reason: 'aguardando transcrição do Plaud', needsContent: true, listedVersion: file.updated_at,
      };
    }

    const row = existing.rows[0];
    const unchanged = planExisting(file, row);
    if (unchanged) {
      await client.query('COMMIT');
      return unchanged;
    }
    await client.query(
      `UPDATE meetings SET title=$2, meeting_date=$3,
         metadata=metadata || jsonb_build_object('duration',$4::numeric,'plaud_header_hash',$5::text),
         updated_at=now() WHERE id=$1`, [row.id, title, date, duration, hash]
    );
    await client.query('COMMIT');
    return { fileId: file.id, meetingId: row.id, outcome: 'updated', needsContent: true, listedVersion: file.updated_at };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function storedTopics(raw: unknown): string[] {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return [raw as string]; }
  }
  return Array.isArray(raw) ? raw : [];
}

/** Cada artefato tem sua própria disponibilidade e soma da última escrita do Plaud.
 * Edições divergentes, inclusive texto apagado, não podem ser sobrescritas. */
export async function ingestPlaudFile(
  fileId: string,
  { getFileContent: fetchContent = getFileContent, allowCreate = true, stage }: IngestDeps = {}
): Promise<IngestResult> {
  const retry = stage?.retry;
  const { file, transcript, summary, topics, artifacts } = await fetchContent(fileId, retry);
  const key = normalizePlaudFileId(fileId);
  if (normalizePlaudFileId(file.id) !== key) {
    throw new Error('O detalhe recebido não corresponde à gravação solicitada.');
  }
  const staged = stage ?? await stagePlaudFile(file, { allowCreate });
  const states: ArtifactState = artifacts ?? {
    transcript: transcript?.trim() ? 'available' : 'absent',
    summary: summary?.trim() ? 'available' : 'absent',
    topics: topics.length ? 'available' : 'absent',
  };
  const unavailable = (Object.keys(states) as Artifact[]).filter(k => states[k] === 'unavailable');
  const preserved: Artifact[] = [];
  const recovered: Artifact[] = [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query<{
      title: string; transcription: string; summary_id: string | null; summary_text: string | null;
      topics: unknown; sync: PlaudSync | null; type: string | null; legacy_analysis: boolean;
    }>(
      `SELECT m.title, m.transcription, m.metadata->'topics' AS topics,
              m.metadata->'plaud_sync' AS sync, m.metadata->>'type' AS type,
              (m.metadata->>'ai_revision' IS NULL AND
                (m.metadata ? 'ai_analysis' OR m.status='summarized')) AS legacy_analysis,
              s.id AS summary_id, s.summary_text
         FROM meetings m
         LEFT JOIN LATERAL (
           SELECT id, summary_text FROM summaries s2
           WHERE s2.meeting_id=m.id ORDER BY s2.created_at DESC LIMIT 1
         ) s ON true
        WHERE m.id=$1 AND m.source IN ('plaud','plaud-mcp')
          AND regexp_replace(m.metadata->>'plaud_file_id', '^of_', '')=$2
        FOR UPDATE OF m`, [staged.meetingId, key]
    );
    if (!row) throw new Error('Gravação não encontrada ao salvar o conteúdo.');
    const hashes = { ...row.sync?.hashes };
    const merge = <T extends string | string[]>(name: Artifact, current: T, incoming: T): T => {
      if (states[name] !== 'available' || (retry && retry[name] !== 'unavailable')) return current;
      const previous = hashes[name];
      const matches = digest(current) === digest(incoming);
      const filled = typeof current === 'string' ? current.trim().length > 0 : current.length > 0;
      if (previous ? previous !== digest(current) : filled && !matches) {
        preserved.push(name);
        return current;
      }
      if (row.sync?.states[name] === 'unavailable' || (!filled && row.sync?.states[name] === 'absent')) {
        recovered.push(name);
      }
      hashes[name] = digest(incoming);
      return incoming;
    };
    const text = merge('transcript', row.transcription ?? '', transcript);
    const note = merge('summary', row.summary_text ?? '', summary.trim());
    const originalTopics = storedTopics(row.topics);
    const nextTopics = merge('topics', originalTopics, topics);
    const changedTopics = digest(nextTopics) !== digest(originalTopics);
    const changedText = text !== row.transcription;
    const changedNote = note !== (row.summary_text ?? '');
    const sync: PlaudSync = {
      states, hashes, checkedAt: Date.now(), version: stage?.listedVersion ?? file.updated_at,
      failures: unavailable.length ? ((row.sync?.failures ?? 0) % 3) + 1 : 0,
    };
    const presentation = detectPresentation(row.title, note);
    const metadata = {
      plaud_raw_file_id: file.id,
      plaud_transcription_status: text.trim() ? 'ready' : 'pending',
      plaud_sync: sync,
      ...(changedText && row.legacy_analysis
        ? { ai_revision: revision([row.type ?? 'nao_classificado', row.transcription]) } : {}),
      ...(changedTopics ? { topics: nextTopics } : {}),
      ...(row.type === 'nao_classificado' && presentation.isPresentation
        ? { plaud_suggested_type: 'treinamento' } : {}),
    };
    await client.query(
      `UPDATE meetings SET
         transcription=$2, transcription_length=length($2),
         metadata=(COALESCE(metadata,'{}'::jsonb) || $3::jsonb),
         status=CASE WHEN transcription IS DISTINCT FROM $2 AND $2 ~ '[^[:space:]]'
                     THEN 'received' ELSE status END,
         updated_at=now()
       WHERE id=$1`, [staged.meetingId, text, JSON.stringify(metadata)]
    );
    if (changedNote) {
      if (row.summary_id) {
        const updated = await client.query(
          `UPDATE summaries SET summary_text=$2 WHERE id=$1 AND summary_text IS NOT DISTINCT FROM $3`,
          [row.summary_id, note, row.summary_text]
        );
        if (!updated.rowCount) throw new Error('O resumo foi alterado durante a sincronização.');
      } else {
        await client.query(`INSERT INTO summaries (meeting_id, summary_text) VALUES ($1,$2)`,
          [staged.meetingId, note]);
      }
    }
    await client.query('COMMIT');
    return {
      fileId, meetingId: staged.meetingId,
      outcome: staged.outcome === 'created' ? 'created' :
        changedText || changedNote || changedTopics ? 'updated' : staged.outcome,
      reason: !text.trim() ? 'aguardando transcrição do Plaud' : undefined,
      unavailable, preserved, recovered,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
