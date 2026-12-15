import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { conversations, opportunities } from '@/lib/db/schema';
import { createConversationAiAnalysis, conversationAiAnalysisSchema } from '@/lib/ai/conversation-analysis-store';
import type { TranscriptionResult } from '@/lib/ai/prompts/process-transcription';
import type { processTranscription } from '@/lib/ai/services/transcription-processor';
import { publishOpportunities } from '@/lib/ai/publish-opportunities';
import {
  lockConversations, MiningConflict, revision, runMining, type Conversation, type Transaction,
} from '@/lib/ai/mining-run';

async function publish(tx: Transaction, current: Conversation, transcription: string, result: TranscriptionResult, runKey: string) {
  const { id, type, source } = current;
  const aiAnalysis = source === 'plaud' ? createConversationAiAnalysis(result) : null;
  const { published, receipt } = await publishOpportunities(tx, [{ ...current, transcription }],
    result.opportunities.map(opp => ({
      ...opp, sources: [{ conversationId: id, excerpt: opp.excerpt, fromTranscription: true }],
    })));

  // O trigger da view preserva a classificação manual e o resumo original do Plaud.
  await tx.update(conversations).set({
    status: 'processado', title: current.title || result.suggestedTitle, transcription,
    ...(aiAnalysis ? {} : {
      summary: result.summary, topics: JSON.stringify(result.topics),
      participants: JSON.stringify(result.participants),
    }),
  }).where(eq(conversations.id, id));

  const metadata = {
    ai_run: runKey,
    ai_revision: revision([type, transcription]),
    ...(aiAnalysis ? { ai_analysis: aiAnalysis } : { ai_problems: result.problems }),
  };
  const updated = await tx.execute(sql`UPDATE meetings
    SET metadata = COALESCE(metadata, '{}'::jsonb) || ${JSON.stringify(metadata)}::jsonb
    WHERE id = ${id}`);
  const [conversation] = await tx.select().from(conversations).where(eq(conversations.id, id));
  if (!updated.rowCount || conversation?.status !== 'processado' ||
      conversation.type !== type || conversation.transcription !== transcription) {
    throw new MiningConflict('A gravação mudou. Confira a conversa e repita a análise.');
  }
  return { value: { conversation, opportunities: published, aiAnalysis, problems: result.problems }, receipt };
}

// Também usado pelos ensaios de persistência, com resultado já gerado.
export async function persistTranscriptionResult(id: string, result: TranscriptionResult) {
  return db.transaction(async tx => {
    const [current] = await lockConversations(tx, [id]);
    return (await publish(tx, current, current.transcription ?? '', result, revision(['direct', id, result]))).value;
  });
}

export async function analyzeConversation(
  snapshot: Conversation, processor: typeof processTranscription,
  transcription = snapshot.transcription ?? '', runId?: string
) {
  const { id, type, source } = snapshot;
  const input = revision([type, transcription]);
  const key = revision(['individual', id, input, runId]);
  return runMining<TranscriptionResult, Awaited<ReturnType<typeof publish>>['value']>({
    key,
    generate: () => processor(transcription),
    validate: async tx => {
      const [row] = await lockConversations(tx, [id]);
      if (row.type !== type || row.source !== source || row.transcription !== snapshot.transcription) {
        throw new MiningConflict('A gravação mudou durante a análise. Atualize e tente novamente.');
      }
      return [row];
    },
    publish: (tx, [row], result) => publish(tx, row, transcription, result, key),
    replay: async (tx, [conversation], receipt) => {
      if (conversation.status !== 'processado' || conversation.transcription !== transcription) return null;
      const { rows: [stored] } = await tx.execute<{ run: string; analysis: unknown; problems: TranscriptionResult['problems'] }>(
        sql`SELECT metadata->>'ai_run' AS run, metadata->'ai_analysis' AS analysis, metadata->'ai_problems' AS problems
            FROM meetings WHERE id = ${id} AND metadata->>'ai_revision' = ${input}`);
      if (!stored) return null;
      if (stored.run !== key) {
        throw new MiningConflict('Uma análise mais recente substituiu esta rodada. Atualize a conversa.');
      }
      const parsed = conversationAiAnalysisSchema.safeParse(stored.analysis);
      const aiAnalysis = source === 'plaud' ? parsed.data ?? null : null;
      if (source === 'plaud' && !aiAnalysis) return null;
      const ids = Object.keys(receipt.sources);
      const existing = ids.length
        ? await tx.select().from(opportunities).where(inArray(opportunities.id, ids)) : [];
      return { conversation, opportunities: existing, aiAnalysis, problems: aiAnalysis?.problems ?? stored.problems ?? [] };
    },
  });
}

export async function markConversationError(snapshot: Conversation) {
  await db.transaction(async tx => {
    const [current] = await lockConversations(tx, [snapshot.id]);
    if (current.status === 'processado' || current.type !== snapshot.type ||
        current.transcription !== snapshot.transcription) return;
    await tx.update(conversations).set({ status: 'erro' }).where(eq(conversations.id, current.id));
  });
}
