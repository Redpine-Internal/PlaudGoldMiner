// Varredura completa do Plaud: pagina listFiles, ingere cada gravação
// (idempotente), registra a execução em app_ingest_runs e, ao final,
// processa com IA as conversas que ficaram pendentes (D2).
// Compartilhado por POST /api/plaud/ingest (cron, com segredo) e
// POST /api/plaud/sync (botão da UI).

import { listInventory } from '@/lib/plaud/inventory';
import { PlaudAuthError } from '@/lib/plaud/tokens';
import { pool } from '@/lib/db';
import { ingestPlaudFile, stagePlaudFile, type PlaudFileStageResult } from '@/lib/plaud/ingest';
import { processPendingConversations, type ProcessPendingSummary } from '@/lib/plaud/process-pending';
import { classifyPendingSpeakerSides, type ClassifySidesSummary } from '@/lib/plaud/classify-pending-sides';
import { startIngestRun, finishIngestRun, type IngestSummary } from '@/lib/plaud/run-log';

export interface FullIngestResult {
  ingest: IngestSummary;
  processing: ProcessPendingSummary;
  sides: ClassifySidesSummary;
}

/**
 * Limiares do guarda-corpo de criação em massa. Uma reconciliação de rotina
 * reencontra quase tudo que lista; criar a maior parte do que se listou é
 * sintoma de chave de idempotência quebrada, não de acervo novo. O piso evita
 * disparar em bases pequenas. Um acervo vazio também passa pela verificação.
 */
const MASS_CREATE_FLOOR = 20;
const MASS_CREATE_RATIO = 0.5;

export class IngestRunError extends Error {
  constructor(message: string, readonly partial: IngestSummary, readonly cause?: unknown) {
    super(message);
    this.name = 'IngestRunError';
  }
}

export class IngestAlreadyRunningError extends Error {
  constructor() {
    super('Já existe uma sincronização do Plaud em andamento.');
    this.name = 'IngestAlreadyRunningError';
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ingestIntervalMs(): number {
  const configured = Number(process.env.PLAUD_INGEST_MIN_INTERVAL_MS ?? '1200');
  return Number.isFinite(configured) && configured >= 0 ? configured : 1200;
}

export async function runFullIngest(trigger: 'manual' | 'cron', maxPages?: number): Promise<FullIngestResult> {
  const lockClient = await pool.connect();
  const lockResult = await lockClient.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_lock(hashtext('plaud-full-ingest')) AS locked`
  );
  if (!lockResult.rows[0]?.locked) {
    lockClient.release();
    throw new IngestAlreadyRunningError();
  }

  const summary: IngestSummary = {
    total: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    awaitingTranscription: 0,
    errors: [],
  };
  let runId: string | null = null;

  try {
    runId = await startIngestRun(trigger);
    // Primeiro obter o universo completo. Uma página repetida ou os dois
    // formatos do mesmo ID não podem diluir a proporção de criações.
    const files = await listInventory(maxPages);
    summary.total = files.size;

    // stagePlaudFile já confirma cada placeholder. Aplicar a proteção aqui,
    // antes de qualquer escrita no acervo, inclusive de metadados existentes.
    const known = new Set<string>();
    if (files.size) {
      const { rows } = await lockClient.query<{ key: string }>(
        `SELECT DISTINCT regexp_replace(metadata->>'plaud_file_id', '^of_', '') AS key
           FROM meetings
          WHERE regexp_replace(metadata->>'plaud_file_id', '^of_', '') = ANY($1::text[])`,
        [[...files.keys()]]
      );
      for (const row of rows) known.add(row.key);
    }
    const planned = files.size - known.size;
    if (planned > MASS_CREATE_FLOOR && planned > files.size * MASS_CREATE_RATIO) {
      throw new IngestRunError(
        `Ingestão abortada: ${planned} de ${files.size} gravações listadas seriam ` +
          'criadas como novas. Verifique a chave de idempotência ou a carga inicial. ' +
          'Nenhuma gravação foi alterada e nenhum conteúdo foi buscado.',
        summary
      );
    }

    const stagedFiles: PlaudFileStageResult[] = [];
    for (const [key, file] of files) {
      try {
        const staged = await stagePlaudFile(file, { allowCreate: !known.has(key) });
        stagedFiles.push(staged);
        // A gravação já foi confirmada, mesmo se o primeiro detalhe falhar.
        summary[staged.outcome] += 1;
      } catch (e) {
        summary.errors.push({ fileId: file.id, message: e instanceof Error ? e.message : String(e) });
      }
    }

    let lastDetailRequestAt = 0;
    for (const staged of stagedFiles) {
      if (staged.needsContent) {
        const remainingWait = ingestIntervalMs() - (Date.now() - lastDetailRequestAt);
        if (remainingWait > 0) await wait(remainingWait);
        lastDetailRequestAt = Date.now();

        try {
          const contentResult = await ingestPlaudFile(staged.fileId, { allowCreate: false });
          if (contentResult.reason === 'aguardando transcrição do Plaud') {
            summary.awaitingTranscription += 1;
          }
          if (staged.outcome === 'skipped' && contentResult.outcome === 'updated') {
            summary.skipped -= 1;
            summary.updated += 1;
          }
        } catch (error) {
          if (error instanceof PlaudAuthError) throw error;
          summary.awaitingTranscription += 1;
          summary.errors.push({
            fileId: staged.fileId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    const processing = await processPendingConversations();

    // Classificação de lado do falante. Best-effort por desenho: a varredura e
    // o processamento já terminaram e estão persistidos, então uma falha do
    // TypeSafe aqui não pode derrubar uma ingestão que deu certo. O que não for
    // classificado agora continua pendente para a próxima execução.
    let sides: ClassifySidesSummary = { classified: 0, skipped: 0, failed: 0, unusable: 0 };
    try {
      sides = await classifyPendingSpeakerSides();
    } catch (e) {
      console.warn(
        `[Sides] Etapa ignorada: ${e instanceof Error ? e.message : String(e)}`
      );
    }

    await finishIngestRun(runId, { ok: summary.errors.length === 0, summary, processing });
    return { ingest: summary, processing, sides };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (runId) {
      await finishIngestRun(runId, { ok: false, summary, errorMessage: message }).catch(() => {});
    }
    throw new IngestRunError(message, summary, error);
  } finally {
    await lockClient.query(`SELECT pg_advisory_unlock(hashtext('plaud-full-ingest'))`).catch(() => {});
    lockClient.release();
  }
}
