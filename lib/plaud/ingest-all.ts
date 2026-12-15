// Varredura completa do Plaud: pagina listFiles, ingere cada gravação
// (idempotente), registra a execução em app_ingest_runs e, ao final,
// processa com IA as conversas que ficaram pendentes (D2).
// Compartilhado por POST /api/plaud/ingest (cron, com segredo) e
// POST /api/plaud/sync (botão da UI).

import { listInventory } from '@/lib/plaud/inventory';
import { PlaudAuthError } from '@/lib/plaud/tokens';
import { pool } from '@/lib/db';
import { normalizePlaudFileId } from '@/lib/conversations/identity';
import {
  ingestPlaudFile, stagePlaudFile, planExisting, stageProjection, type StageRow, type PlaudFileStageResult,
} from '@/lib/plaud/ingest';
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
  // O serviço e o agendador encerram a requisição em 900 s. Reserve tempo
  // para a última chamada em voo, processamento e fechamento do histórico.
  const started = Date.now();
  const detailDeadline = started + 600_000;
  const lockClient = await pool.connect();
  const lockResult = await lockClient.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_lock(hashtext('plaud-full-ingest')) AS locked`
  ).catch(error => {
    lockClient.release(true);
    throw error;
  });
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
    progress: {
      mode: 'unknown', planned: 0, confirmed: 0, interrupted: 0, deferred: 0, nextFile: null,
      unavailable: 0, recovered: 0, preserved: 0,
    },
  };
  const progress = summary.progress;
  let runId: string | null = null;

  try {
    runId = await startIngestRun(trigger);
    // Primeiro obter o universo completo. Uma página repetida ou os dois
    // formatos do mesmo ID não podem diluir a proporção de criações.
    const files = await listInventory(maxPages, detailDeadline);
    summary.total = files.size;

    // stagePlaudFile já confirma cada placeholder. Aplicar a proteção aqui,
    // antes de qualquer escrita no acervo, inclusive de metadados existentes.
    const known = new Map<string, StageRow>();
    if (files.size) {
      const { rows } = await lockClient.query<StageRow & { key: string }>(
        `SELECT regexp_replace(m.metadata->>'plaud_file_id', '^of_', '') AS key, ${stageProjection}
           FROM meetings m
          WHERE m.source IN ('plaud','plaud-mcp')
            AND regexp_replace(m.metadata->>'plaud_file_id', '^of_', '') = ANY($1::text[])`,
        [[...files.keys()]]
      );
      for (const row of rows) {
        if (known.has(row.key)) throw new Error('Identidade Plaud ambígua no acervo. Confira os vínculos.');
        known.set(row.key, row);
      }
    }
    const { rows: [previous] } = await lockClient.query<{ has_plaud: boolean; resume: string | null }>(
      `SELECT EXISTS(SELECT 1 FROM meetings WHERE source IN ('plaud','plaud-mcp')) AS has_plaud,
        (SELECT progress->>'nextFile' FROM app_ingest_runs
          WHERE id<>$1 AND progress ? 'nextFile' ORDER BY started_at DESC, id DESC LIMIT 1) AS resume`,
      [runId]
    );
    progress.mode = known.size || previous?.has_plaud ? 'reconciliation' : 'initial';
    const planned = files.size - known.size;
    progress.planned = planned;
    progress.interrupted = planned;
    if (planned > MASS_CREATE_FLOOR && planned > files.size * MASS_CREATE_RATIO) {
      throw new IngestRunError(
        `Ingestão abortada: ${planned} de ${files.size} gravações listadas seriam ` +
          'criadas como novas. Verifique a chave de idempotência ou a carga inicial. ' +
          'Nenhuma gravação foi alterada e nenhum conteúdo foi buscado.',
        summary
      );
    }

    const stagedFiles: PlaudFileStageResult[] = [];
    const keys = [...files.keys()].sort();
    const start = Math.max(0, keys.indexOf(previous?.resume ?? ''));
    const order = [...keys.slice(start), ...keys.slice(0, start)];
    for (const [index, key] of order.entries()) {
      if (Date.now() >= detailDeadline) {
        progress.deferred += order.length - index;
        progress.nextFile = key;
        break;
      }
      const file = files.get(key)!;
      const local = known.get(key);
      try {
        // Consultas em bloco só autorizam pular a escrita. Criação ou
        // atualização sempre revalida a origem sob bloqueio.
        const staged = (local?.id && planExisting(file, local)) ||
          await stagePlaudFile(file, { allowCreate: !known.has(key) });
        if (staged.needsContent) stagedFiles.push(staged);
        else if (staged.reason) summary.awaitingTranscription++;
        summary[staged.outcome]++;
        progress.confirmed = summary.created;
        if (!known.has(key)) progress.interrupted--;
      } catch {
        summary.errors.push({ fileId: file.id, message: 'Falha ao registrar a gravação.' });
      }
    }

    let lastDetailRequestAt = 0;
    let refreshes = 0;
    // As gravações sem transcrição e as falhas transitórias têm precedência
    // sobre a revisão periódica do acervo já preenchido.
    stagedFiles.sort((a, b) => Number(!!a.refresh) - Number(!!b.refresh));
    for (const [index, staged] of stagedFiles.entries()) {
      const remainingWait = Math.max(0, ingestIntervalMs() - (Date.now() - lastDetailRequestAt));
      const reachedReviewLimit = staged.refresh && refreshes >= 20;
      if (Date.now() + remainingWait >= detailDeadline || reachedReviewLimit) {
        if (reachedReviewLimit) progress.reviewDeferred = stagedFiles.length - index;
        progress.deferred += stagedFiles.length - index;
        progress.nextFile ??= normalizePlaudFileId(staged.fileId);
        break;
      }
      if (staged.refresh) refreshes++;
      if (remainingWait > 0) await wait(remainingWait);
      lastDetailRequestAt = Date.now();

      try {
        const content = await ingestPlaudFile(staged.fileId, { allowCreate: false, stage: staged });
        if (content.reason === 'aguardando transcrição do Plaud') summary.awaitingTranscription++;
        if (staged.outcome === 'skipped' && content.outcome === 'updated') {
          summary.skipped--;
          summary.updated++;
        }
        progress.unavailable += content.unavailable?.length ?? 0;
        progress.recovered += content.recovered?.length ?? 0;
        progress.preserved += content.preserved?.length ?? 0;
        if (content.unavailable?.length) summary.errors.push({
          fileId: staged.fileId, message: `Conteúdo indisponível (${content.unavailable.join(', ')}).`,
        });
      } catch (error) {
        if (error instanceof PlaudAuthError) {
          progress.nextFile = normalizePlaudFileId(staged.fileId);
          progress.deferred += stagedFiles.length - index;
          throw error;
        }
        if (staged.reason) summary.awaitingTranscription++;
        summary.errors.push({ fileId: staged.fileId, message: 'Falha ao recuperar a gravação.' });
      }
    }
    const processing = await processPendingConversations({ deadline: started + 795_000 });
    progress.processingDeferred = processing.deferred;
    let sides: ClassifySidesSummary = { classified: 0, skipped: 0, failed: 0, unusable: 0 };
    try {
      sides = await classifyPendingSpeakerSides(undefined, started + 855_000);
    } catch {
      sides.failed++;
      console.warn('[Sides] Falha na etapa de classificação.');
    }
    progress.sides = sides;
    const ok = summary.errors.length === 0 && !processing.failed && !sides.failed &&
      !processing.deferred && !sides.deferred && progress.deferred === (progress.reviewDeferred ?? 0);
    await finishIngestRun(runId, { ok, summary, processing });
    return { ingest: summary, processing, sides };
  } catch (error) {
    const message = error instanceof IngestRunError || error instanceof PlaudAuthError ||
      (error instanceof Error && /^(Paginação|O Plaud repetiu|Falha de paginação|Identidade Plaud|Tempo insuficiente)/.test(error.message))
      ? error.message : 'Não foi possível concluir a sincronização do Plaud.';
    if (runId) {
      await finishIngestRun(runId, { ok: false, summary, errorMessage: error instanceof PlaudAuthError ? 'Falha na autenticação do Plaud.' : message }).catch(() => {});
    }
    throw new IngestRunError(message, summary, error);
  } finally {
    const unlocked = await lockClient.query(`SELECT pg_advisory_unlock(hashtext('plaud-full-ingest'))`)
      .then(() => true, () => false);
    lockClient.release(!unlocked);
  }
}
