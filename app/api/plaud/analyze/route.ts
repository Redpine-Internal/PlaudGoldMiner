import { NextRequest } from 'next/server';
import { z } from 'zod';
import { getFileContent } from '@/lib/plaud/client';
import { PlaudAuthError, PLAUD_AUTH_CLIENT_MESSAGE } from '@/lib/plaud/tokens';
import { processTranscription } from '@/lib/ai/services/transcription-processor';
import { analyzeConversation, markConversationError } from '@/lib/ai/persist-result';
import { db } from '@/lib/db';
import { conversations } from '@/lib/db/schema';
import { sql } from 'drizzle-orm';
import { MiningConflict } from '@/lib/ai/mining-run';
import { normalizePlaudFileId, plaudIdentity } from '@/lib/conversations/identity';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';

// Plaud recording ids are 32-hex; they don't exist in our DB until analyzed.
const analyzeRequestSchema = z.object({
  runId: z.string().uuid().optional(),
  fileId: z.string().regex(/^(?:of_)?[0-9a-f]{32}$/i, 'Invalid Plaud file id'),
});

function toTimestamp(dateStr: string): Date {
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? new Date() : d;
}

/**
 * Bridge: analyze a real Plaud recording into local opportunities.
 *
 * The Plaud recording lives only in the Plaud API (32-hex id) — /api/process
 * requires a local UUID conversation. This endpoint persists the recording as a
 * local conversation (upsert by sourceFileId so re-analyzing doesn't duplicate),
 * runs the same AI pipeline, and returns the LOCAL conversation id so the UI can
 * show the generated opportunities.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { fileId, runId } = analyzeRequestSchema.parse(body);

    // Pull transcript/summary/topics from the real Plaud recording.
    const { file, transcript, summary, topics } = await getFileContent(fileId);

    if (!transcript || transcript.trim().length === 0) {
      return Response.json(
        { error: 'Esta gravação ainda não tem transcrição no Plaud para analisar.' },
        { status: 400 }
      );
    }

    const key = normalizePlaudFileId(fileId);
    if (normalizePlaudFileId(file.id) !== key) {
      return Response.json({ error: 'O Plaud retornou outra gravação.' }, { status: 409 });
    }
    const local = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 42))`);
      const [existing] = await tx.select().from(conversations)
        .where(plaudIdentity(key)).limit(1);
      if (existing) return { id: existing.id, existing };
      const id = crypto.randomUUID();
      await tx.insert(conversations).values({
        id, title: file.name || 'Conversa do Plaud',
        date: toTimestamp(file.start_at || file.created_at || ''),
        type: 'nao_classificado', status: 'pendente', transcription: transcript,
        summary: summary || null, topics: topics.length ? JSON.stringify(topics) : null,
        source: 'plaud', sourceFileId: key,
      });
      return { id, existing: null };
    });
    if (!local.existing || !isMiningEligibleConversationType(local.existing.type)) {
      return Response.json({
        error: 'Classifique esta gravação como uma reunião elegível antes de analisá-la.',
        data: { conversationId: local.id },
      }, { status: 409 });
    }

    const text = local.existing.transcription?.trim() ? local.existing.transcription : transcript;
    const result = await analyzeConversation(local.existing, processTranscription, text, runId);
    if (!result.success) {
      await markConversationError(local.existing);
      return Response.json({ error: result.error.message, code: result.error.code },
        { status: result.error.code === 'RATE_LIMIT' ? 429 : 500 });
    }
    return Response.json({ data: { conversationId: local.id, ...result.data } });
  } catch (error) {
    if (error instanceof MiningConflict) return Response.json({ error: error.message }, { status: 409 });
    if (error instanceof z.ZodError) {
      return Response.json(
        {
          error: 'Validation failed',
          details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
        },
        { status: 400 }
      );
    }
    if (error instanceof PlaudAuthError) {
      console.error('[API] POST /api/plaud/analyze plaud auth error');
      return Response.json(
        { error: PLAUD_AUTH_CLIENT_MESSAGE, code: 'plaud_auth' },
        { status: 401 }
      );
    }
    console.error('[API] POST /api/plaud/analyze error');
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
