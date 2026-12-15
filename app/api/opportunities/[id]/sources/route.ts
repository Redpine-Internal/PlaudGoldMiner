import { readSpeakerSides, sideOf, supportsIntentJudgement, SPEAKER_SIDES_VERSION } from '@/lib/conversations/speaker-sides-store';
import { NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { lerTrechoVerificado } from '@/lib/ai/excerpt-provenance';
import { miningEligibleSql } from '@/lib/conversations/classification';

// Conversas que originaram a oportunidade, com o trecho que serve de
// justificativa. Lê app_opportunity_sources (N fontes por oportunidade) e traz
// título/data da conversa para exibição no modal.
//
// O trecho nem sempre é fala: quando a análise roda sobre resumos e não se acha
// a passagem equivalente na transcrição, o que sobra é paráfrase da IA. A
// procedência vem marcada no próprio texto e é separada aqui, para o modal
// citar só o que foi realmente dito.
interface SourceRow {
  id: string;
  conversation_id: string | null;
  excerpt: string | null;
  transcription: string | null;
  speaker_sides?: unknown;
  conversation_title: string | null;
  conversation_date: string | null;
}

// O lado é uma inferência separada da literalidade. Só um turno identificado
// com a classificação da transcrição atual pode receber essa indicação.
function attributedTurn(row: SourceRow, literal: string | null) {
  const stored = readSpeakerSides({ speaker_sides: row.speaker_sides });
  if (!literal || !stored || stored.v !== SPEAKER_SIDES_VERSION || !row.transcription) return;
  const pos = row.transcription.indexOf(literal);
  if (pos < 0 || literal.includes('\n')) return;
  const start = row.transcription.lastIndexOf('\n', pos - 1) + 1;
  const label = row.transcription.slice(start, pos).match(/^([^:\n]{1,80}):\s/)?.[1]?.trim();
  if (!label || !stored.sides.some(s => s.label === label)) return;
  return { speaker: label, inferredSide: supportsIntentJudgement(stored) ? sideOf(stored, label) : 'indeterminado' };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    const res = await pool.query<SourceRow>(
      `SELECT s.id,
              s.conversation_id,
              s.excerpt,
              CASE WHEN s.excerpt LIKE '[fala] %' THEN c.transcription END AS transcription,
              CASE WHEN s.excerpt LIKE '[fala] %' AND m.metadata->>'speaker_sides_revision'=md5(c.transcription)
                   THEN m.metadata->'speaker_sides' END AS speaker_sides,
              c.title            AS conversation_title,
              c.date::text       AS conversation_date
         FROM app_opportunity_sources s
         JOIN conversations c ON c.id::text = s.conversation_id
         JOIN meetings m ON m.id = c.id
        WHERE s.opportunity_id = $1
          AND ${miningEligibleSql('c.type')}
        ORDER BY c.date DESC NULLS LAST, s.created_at ASC`,
      [id]
    );

    return NextResponse.json({
      data: res.rows.map((r) => {
        const { texto, daTranscricao } = lerTrechoVerificado(r.excerpt, r.transcription);
        return {
          id: r.id,
          conversationId: r.conversation_id,
          conversationTitle: r.conversation_title,
          conversationDate: r.conversation_date,
          excerpt: texto,
          fromTranscription: daTranscricao,
          ...(daTranscricao ? attributedTurn(r, texto) : {}),
        };
      }),
    });
  } catch {
    console.error('Error fetching opportunity sources');
    return NextResponse.json(
      { error: 'Failed to fetch opportunity sources' },
      { status: 500 }
    );
  }
}
