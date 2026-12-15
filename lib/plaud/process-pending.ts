// A reserva da análise é compartilhada com as rotas manuais.
import { MiningConflict } from '@/lib/ai/mining-run';
import { db } from '@/lib/db';
import { conversations } from '@/lib/db/schema';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { processTranscription } from '@/lib/ai/services/transcription-processor';
import { analyzeConversation, markConversationError } from '@/lib/ai/persist-result';
import { MINING_ELIGIBLE_CONVERSATION_TYPES } from '@/lib/conversations/classification';

export interface ProcessPendingSummary {
  processed: number;
  failed: number;
  deferred?: boolean;
}

type Processor = typeof processTranscription;
let processor: Processor = processTranscription;

export async function processPendingConversations(
  options?: { limit?: number; ids?: string[]; deadline?: number }
): Promise<ProcessPendingSummary> {
  const filters = [
    eq(conversations.status, 'pendente'),
    sql`${conversations.transcription} ~ '[^[:space:]]'`,
    inArray(conversations.type, MINING_ELIGIBLE_CONVERSATION_TYPES),
  ];
  if (options?.ids?.length) filters.push(inArray(conversations.id, options.ids));

  const limit = options?.limit ?? 500;
  const signal = options?.deadline === undefined ? undefined
    : AbortSignal.timeout(Math.max(0, options.deadline - Date.now()));
  const pending = await db
    .select()
    .from(conversations)
    .where(and(...filters))
    .orderBy(asc(conversations.date), asc(conversations.id))
    .limit(limit + 1);

  const summary: ProcessPendingSummary = { processed: 0, failed: 0 };
  if (pending.length > limit) summary.deferred = true;
  for (const conv of pending.slice(0, limit)) {
    if (signal?.aborted || (options?.deadline != null && Date.now() >= options.deadline)) {
      summary.deferred = true;
      break;
    }
    // Placeholders do Plaud usam texto vazio enquanto a transcrição não
    // existe. Nunca envie vazio/espaços para a IA: reconsultar o Plaud não
    // pode gerar consumo de tokens por si só.
    if (!conv.transcription?.trim()) continue;
    try {
      const result = await analyzeConversation(conv, text => processor(text, { signal }));
      if (!result.success) {
        await markConversationError(conv);
        summary.failed += 1;
        console.error('[process-pending] IA falhou', conv.id, result.error.code);
        continue;
      }
      summary.processed += 1;
    } catch (e) {
      if (signal?.aborted) {
        summary.deferred = true;
        break;
      }
      if (e instanceof MiningConflict) continue;
      summary.failed += 1;
      console.error('[process-pending] erro de processamento', conv.id);
    }
  }
  return summary;
}

// Só para scripts de verificação (injeta o processador para não chamar a IA real).
export const __testing = {
  setProcessor(fn: Processor) { processor = fn; },
  reset() { processor = processTranscription; },
};
