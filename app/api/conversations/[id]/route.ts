import { getConversationAiAnalysisById } from '@/lib/ai/conversation-analysis-store';
import { revision } from '@/lib/ai/mining-run';
import { conversationIdentity, isPlaudLink, normalizePlaudFileId } from '@/lib/conversations/identity';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';
import { detectPresentation } from '@/lib/conversations/presentation-detector';
import { loadPlaudDetail } from '@/lib/plaud/detail';
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { conversations } from '@/lib/db/schema';
import { eq, getTableColumns, sql } from 'drizzle-orm';
import { z } from 'zod';
import { conversationDuration } from '@/lib/presentation/conversation-duration';
import { getFile } from '@/lib/plaud/client';
import {
  conversationUpdateSchema,
  formatZodError,
} from '@/lib/validators/conversation';

/**
 * URL do áudio da gravação. O arquivo não fica no banco: o Plaud emite uma URL
 * assinada e temporária, buscada a cada leitura do detalhe.
 *
 * O id é guardado sem o prefixo `of_` (chave de idempotência da ingestão), mas a
 * API do Plaud só responde à forma prefixada — o id nu devolve 404. Por isso o
 * prefixo é reposto aqui na chamada.
 *
 * Falha do Plaud (offline, token expirado, gravação removida) não pode derrubar
 * a conversa: sem áudio, o detalhe continua servindo transcrição e resumo.
 */
async function plaudAudioUrl(
  source: string | null,
  sourceFileId: string | null,
): Promise<string | null> {
  if (source !== 'plaud' || !sourceFileId) return null;
  const remoteId = sourceFileId;
  try {
    const file = await getFile(remoteId, AbortSignal.timeout(5_000));
    return normalizePlaudFileId(file.id) === normalizePlaudFileId(remoteId)
      ? file.presigned_url ?? null : null;
  } catch {
    console.warn('[API] Áudio do Plaud indisponível.');
    return null;
  }
}

type RouteParams = { params: Promise<{ id: string }> };

// GET /api/conversations/[id] - Get a specific conversation
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;

    const explicitPlaud = request.nextUrl.searchParams.get('source') === 'plaud';
    const result = await db.select({
      ...getTableColumns(conversations),
      rawPlaudId: sql<string | null>`(SELECT m.metadata->>'plaud_raw_file_id' FROM meetings m
        WHERE m.id=conversations.id AND m.source IN ('plaud','plaud-mcp'))`,
    }).from(conversations)
      .where(conversationIdentity(id, explicitPlaud)).limit(2);

    if (result.length > 1) {
      return Response.json({ error: 'Este link é ambíguo. Abra a conversa pelo acervo.' }, { status: 409 });
    }
    if (!result.length && isPlaudLink(id)) return loadPlaudDetail(id);
    if (result.length === 0) {
      return Response.json({ error: 'Conversation not found' }, { status: 404 });
    }

    const { rawPlaudId, ...conversation } = result[0];
    const raw = conversation.sourceFileId;
    const remote = rawPlaudId && raw && normalizePlaudFileId(rawPlaudId) === normalizePlaudFileId(raw)
      ? rawPlaudId : raw && !raw.startsWith('of_') ? `of_${raw}` : raw;
    const plaud = conversation.source === 'plaud';
    const [audioUrl, persisted] = await Promise.all([
      plaudAudioUrl(conversation.source, remote),
      plaud && isMiningEligibleConversationType(conversation.type)
        ? getConversationAiAnalysisById(conversation.id) : null,
    ]);
    const status =
      conversation.source === 'plaud' && !conversation.transcription?.trim()
        ? 'aguardando_transcricao'
        : conversation.status;
    return Response.json({
      data: {
        ...conversation,
        status,
        duration: conversationDuration(conversation.duration, conversation.source),
        audioUrl,
        localConversationId: conversation.id,
        aiAnalysis: persisted?.type === conversation.type ? persisted?.analysis ?? null : null,
        suggestedType: plaud && conversation.type === 'nao_classificado' &&
          detectPresentation(conversation.title, conversation.summary).isPresentation ? 'treinamento' : null,
      },
    });
  } catch {
    console.error('[API] Falha ao consultar a conversa.');
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH /api/conversations/[id] - Update a conversation
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const body = await request.json();
    const validated = conversationUpdateSchema.parse(body);

    // Prepare update data (only include non-undefined fields).
    // updated_at é setado pelo trigger INSTEAD OF da view (now()).
    const updateData: Record<string, unknown> = {};

    if (validated.title !== undefined) updateData.title = validated.title;
    if (validated.date !== undefined) updateData.date = validated.date;
    if (validated.duration !== undefined) updateData.duration = validated.duration;
    if (validated.type !== undefined) updateData.type = validated.type;
    if (validated.status !== undefined) updateData.status = validated.status;
    if (validated.transcription !== undefined) updateData.transcription = validated.transcription;
    if (validated.summary !== undefined) updateData.summary = validated.summary;
    if (validated.topics !== undefined) updateData.topics = JSON.stringify(validated.topics);
    if (validated.participants !== undefined) updateData.participants = JSON.stringify(validated.participants);
    if (validated.tags !== undefined) updateData.tags = JSON.stringify(validated.tags);

    const updated = await db.transaction(async tx => {
      // Preserve a análise legada com a revisão de origem antes de alterar a
      // entrada. O bloqueio impede que uma análise concorrente herde a revisão.
      const { rows: [current] } = await tx.execute<{
        type: string; transcription: string | null; legacy: boolean;
      }>(sql`SELECT COALESCE(metadata->>'type','nao_classificado') AS type, transcription,
          (source IN ('plaud','plaud-mcp') AND metadata->>'ai_revision' IS NULL
           AND (metadata ? 'ai_analysis' OR status='summarized')) AS legacy
        FROM meetings WHERE id=${id} FOR UPDATE`);
      if (!current) return null;
      if (current.legacy && (
        (validated.type !== undefined && validated.type !== current.type) ||
        (validated.transcription !== undefined && validated.transcription !== current.transcription)
      )) {
        const original = revision([current.type, current.transcription]);
        await tx.execute(sql`UPDATE meetings SET metadata=COALESCE(metadata,'{}'::jsonb)
          || jsonb_build_object('ai_revision', ${original}::text) WHERE id=${id}`);
      }
      await tx.update(conversations).set(updateData).where(eq(conversations.id, id));
      // A view usa um trigger INSTEAD OF. Releia o registro ainda sob bloqueio.
      const [row] = await tx.select().from(conversations).where(eq(conversations.id, id)).limit(1);
      return row;
    });
    if (!updated) {
      return Response.json({ error: 'Conversation not found' }, { status: 404 });
    }

    return Response.json({ data: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json(formatZodError(error), { status: 400 });
    }
    console.error('[API] Falha ao editar a conversa.');
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE /api/conversations/[id] - Delete a conversation
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;

    // Check if conversation exists
    const existing = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, id))
      .limit(1);

    if (existing.length === 0) {
      return Response.json({ error: 'Conversation not found' }, { status: 404 });
    }

    await db
      .delete(conversations)
      .where(eq(conversations.id, id));

    return new Response(null, { status: 204 });
  } catch {
    console.error('[API] Falha ao excluir a conversa.');
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
