import { pool } from '@/lib/db';
import { normalizePlaudFileId } from '@/lib/plaud/ingest';
import { listInventory } from '@/lib/plaud/inventory';
import { PlaudAuthError, PLAUD_AUTH_CLIENT_MESSAGE } from '@/lib/plaud/tokens';

/**
 * Observabilidade da ingestão: quantas gravações existem no Plaud, quantas já
 * estão no banco, quais faltam (o "gap" que deveria ser sempre 0) e as últimas
 * execuções de ingestão.
 */
export async function GET() {
  try {
    // IDs no Plaud (paginado).
    const plaudIds = await listInventory();

    // IDs já no banco.
    const dbRes = await pool.query<{ pf: string; has_transcription: boolean }>(
      `SELECT metadata->>'plaud_file_id' AS pf,
              transcription ~ '[^[:space:]]' AS has_transcription
         FROM meetings
        WHERE source IN ('plaud','plaud-mcp') AND metadata->>'plaud_file_id' IS NOT NULL`
    );
    const dbIds = new Set(dbRes.rows.map((r) => normalizePlaudFileId(r.pf)));
    const missing = [...plaudIds].filter(([id]) => !dbIds.has(id)).map(([, file]) => file.id);
    const withTranscription = new Set(
      dbRes.rows.filter((r) => r.has_transcription).map((r) => normalizePlaudFileId(r.pf))
    ).size;
    const awaitingTranscription = dbIds.size - withTranscription;

    const runs = await pool.query(
      `SELECT id, trigger, started_at, finished_at, ok, total, created, updated, skipped,
              processed, process_failed, progress, jsonb_array_length(errors) AS error_count, error_message
         FROM app_ingest_runs ORDER BY started_at DESC LIMIT 10`
    );

    return Response.json({
      data: {
        plaudTotal: plaudIds.size,
        inDatabase: dbIds.size,
        withTranscription,
        awaitingTranscription,
        missingCount: missing.length,
        missingIds: missing,
        lastRuns: runs.rows,
      },
    });
  } catch (error) {
    if (error instanceof PlaudAuthError) {
      console.error('[API] GET /api/plaud/ingest/status auth error');
      return Response.json({ error: PLAUD_AUTH_CLIENT_MESSAGE, code: 'plaud_auth' }, { status: 401 });
    }
    console.error('[API] GET /api/plaud/ingest/status error');
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
