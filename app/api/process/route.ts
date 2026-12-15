import { NextRequest } from 'next/server';
import { z } from 'zod';
import { processTranscription } from '@/lib/ai/services/transcription-processor';
import { analyzeConversation, markConversationError } from '@/lib/ai/persist-result';
import { MiningConflict } from '@/lib/ai/mining-run';
import { db } from '@/lib/db';
import { conversations } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';

// Request validation schema
const processRequestSchema = z.object({
  runId: z.string().uuid().optional(),
  conversationId: z.string().uuid('Invalid conversation ID'),
});

// POST /api/process - Process a conversation's transcription with AI
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { conversationId, runId } = processRequestSchema.parse(body);

    // Fetch the conversation
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);

    if (!conversation) {
      return Response.json({ error: 'Conversation not found' }, { status: 404 });
    }

    if (!isMiningEligibleConversationType(conversation.type)) {
      return Response.json(
        { error: 'Classifique esta gravação como uma reunião elegível antes de analisá-la.' },
        { status: 409 }
      );
    }

    // Check if transcription exists
    if (!conversation.transcription?.trim()) {
      return Response.json(
        { error: 'Conversation has no transcription to process' },
        { status: 400 }
      );
    }

    const result = await analyzeConversation(conversation, processTranscription, conversation.transcription, runId);
    if (!result.success) {
      await markConversationError(conversation);
      return Response.json({ error: result.error.message, code: result.error.code },
        { status: result.error.code === 'RATE_LIMIT' ? 429 : 500 });
    }
    return Response.json({ data: result.data });
  } catch (error) {
    if (error instanceof MiningConflict) return Response.json({ error: error.message }, { status: 409 });
    if (error instanceof z.ZodError) {
      return Response.json(
        {
          error: 'Validation failed',
          details: error.issues.map((e) => ({
            path: e.path.join('.'),
            message: e.message,
          })),
        },
        { status: 400 }
      );
    }

    console.error('[API] POST /api/process error');
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
