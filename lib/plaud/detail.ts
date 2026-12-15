import { normalizePlaudFileId } from '@/lib/conversations/identity';
import { NextResponse } from 'next/server';
import { getFileContent, PlaudApiError } from '@/lib/plaud/client';
import { PlaudAuthError, PLAUD_AUTH_CLIENT_MESSAGE } from '@/lib/plaud/tokens';
import { getConversationAiAnalysisByPlaudFileId } from '@/lib/ai/conversation-analysis-store';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';

function formatDuration(ms: number): string {
  const totalMin = Math.round(ms / 60000);
  if (totalMin <= 0) return '';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h && m) return `${h}h ${m}min`;
  if (h) return `${h}h`;
  return `${m}min`;
}

/**
 * On-demand detail for a single Plaud recording ("transcript/summary load on demand").
 * Shaped to match the OutputPanel's ConversationDetail. Transcript/summary are
 * pulled from the recording's segments; empty means Plaud hasn't processed it yet.
 */
export async function loadPlaudDetail(id: string) {
  try {
    const [{ file, transcript, summary, topics }, persisted] = await Promise.all([
      getFileContent(id).catch(error => {
        if (error instanceof PlaudApiError && error.status === 404 && !id.startsWith('of_')) {
          return getFileContent(`of_${id}`);
        }
        throw error;
      }),
      getConversationAiAnalysisByPlaudFileId(id),
    ]);
    if (normalizePlaudFileId(file.id) !== normalizePlaudFileId(id)) {
      return NextResponse.json({ error: 'A gravação retornada pelo Plaud não corresponde ao pedido.' }, { status: 502 });
    }
    const conversationType = persisted?.type ?? 'nao_classificado';
    return NextResponse.json({
      data: {
        id: file.id,
        sourceFileId: file.id,
        title: file.name ?? '',
        date: (file.start_at || file.created_at || '').slice(0, 10),
        duration: formatDuration(file.duration ?? 0) || null,
        type: conversationType,
        status: transcript ? ('processado' as const) : ('aguardando_transcricao' as const),
        summary: summary || null,
        transcription: transcript || null,
        // Panel expects topics as a JSON-encoded string array.
        topics: topics.length ? JSON.stringify(topics) : null,
        participants: null,
        tags: null,
        audioUrl: file.presigned_url ?? null,
        source: 'plaud',
        localConversationId: persisted?.localConversationId ?? null,
        aiAnalysis: isMiningEligibleConversationType(conversationType)
          ? persisted?.analysis ?? null
          : null,
      },
    });
  } catch (error) {
    if (error instanceof PlaudApiError && error.status === 404) {
      return NextResponse.json({ error: 'Gravação não encontrada no Plaud.' }, { status: 404 });
    }
    if (error instanceof PlaudAuthError) {
      console.error('Plaud auth error fetching file detail');
      return NextResponse.json(
        { error: PLAUD_AUTH_CLIENT_MESSAGE, code: 'plaud_auth' },
        { status: 401 }
      );
    }
    console.error('Error fetching Plaud file detail');
    return NextResponse.json({ error: 'Falha ao consultar o Plaud.' }, { status: 502 });
  }
}
