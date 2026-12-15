import { localizarTrechoLiteral } from '@/lib/ai/excerpt-provenance';
import { selectEvidence, candidateId, type EvidenceCandidate } from '@/lib/ai/services/evidence-selector';
import { isTypeSafeConfigured } from '@/lib/ai/typesafe-client';

export interface AnchorResult {
  /** Passagem a exibir; `null` quando não há nada melhor que o texto original. */
  excerpt: string | null;
  /** `true` só quando se sabe que é fala literal de alguém na reunião. */
  fromTranscription: boolean;
  /** Por que não confirmou — para log e medição, não para a tela. */
  reason?:
    | 'nao-existe'
    | 'e-pergunta'
    | 'baixa-confianca'
    | 'indisponivel'
    | 'sem-candidatos'
    | 'nao-e-afirmacao';
}

/**
 * Reconhece o excerpt que é índice de assuntos, não afirmação.
 *
 * No modo resumo a IA às vezes devolve a lista de tópicos da conversa —
 * "Controles diretos vs treinamentos; Controles críticos na rodovia;
 * Treinamento de sinalização" — em vez de uma frase sobre a dor. Medido em
 * produção: 12 de 46 fontes vieram assim, e nenhuma delas confirmou.
 *
 * Isso não é falha do julgamento; é pergunta mal formulada. Uma lista de cinco
 * assuntos não tem passagem correspondente na fala, porque não afirma nada — e
 * as palavras-chave de cinco assuntos diferentes fazem o pré-filtro promover as
 * janelas que tocam em tudo superficialmente em vez da que relata a dor.
 *
 * Mandar isso ao modelo gasta chamada para ouvir "não existe", que é a resposta
 * correta à pergunta errada.
 */
export function isTopicList(phrase: string): boolean {
  const t = phrase.trim();
  if (t.includes('[...]')) return true;
  // Ponto-e-vírgula separa itens; duas ou mais separações indicam enumeração.
  // Uma só pode ser pontuação legítima de uma frase composta.
  return (t.match(/;/g) ?? []).length >= 2;
}

/**
 * Quantas passagens vão ao julgamento.
 *
 * O Choice aceita bem mais, mas cada opção é contexto e a chance de a certa
 * estar fora das 12 melhores é pequena — enquanto o custo de mandar 100 é
 * certo.
 */
export const MAX_CANDIDATES = 12;

/** Passagem curta demais não sustenta citação; longa demais não cabe no card. */
const MIN_CHARS = 40;
const MAX_CHARS = 600;

/**
 * Recorta janelas sobrepostas sem apagar respostas curtas ou reconstruir a fala.
 *
 * A sobreposição existe porque a fala que sustenta a dor pode estar na fronteira
 * entre duas janelas; sem ela, a passagem certa chega ao julgamento partida ao
 * meio.
 */
export function buildCandidates(
  transcription: string,
  rank: (text: string) => number,
  limit = MAX_CANDIDATES
): EvidenceCandidate[] {
  const starts = [0];
  for (const match of transcription.matchAll(/(?<=[.!?])\s+|\n+/g)) {
    starts.push(match.index + match[0].length);
  }

  const WINDOW = 3;
  const STEP = 2;
  const janelas: { text: string; score: number }[] = [];
  for (let i = 0; i < starts.length; i += STEP) {
    const text = transcription.slice(starts[i], starts[i + WINDOW]).trim().slice(0, MAX_CHARS);
    if (text.length < MIN_CHARS) continue;
    janelas.push({ text, score: rank(text) });
  }

  return janelas
    .filter((j) => j.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((j, i) => ({ id: candidateId(i), text: j.text }));
}

export interface AnchorDeps {
  /** Pontua uma janela para o pré-filtro. */
  rank: (transcription: string, phrase: string, window: string) => number;
}

/** O pré-filtro léxico nunca confirma uma síntese sozinho. */
export async function anchorEvidence(
  pain: string,
  phrase: string,
  transcription: string,
  deps: AnchorDeps,
  opts: { signal?: AbortSignal } = {}
): Promise<AnchorResult> {
  if (isTopicList(phrase)) {
    return { excerpt: phrase, fromTranscription: false, reason: 'nao-e-afirmacao' };
  }
  if (!isTypeSafeConfigured()) {
    return { excerpt: phrase, fromTranscription: false, reason: 'indisponivel' };
  }
  const candidates = buildCandidates(transcription, (w) => deps.rank(transcription, phrase, w));
  return judgeCandidates(pain, phrase, transcription, candidates, opts.signal);
}

/** Reavalia somente o trecho salvo. Outra passagem jamais confirma a citação antiga. */
export async function rejudgeEvidence(
  pain: string | null,
  phrase: string,
  transcription: string
): Promise<AnchorResult> {
  const original = localizarTrechoLiteral(phrase, transcription);
  if (!original) return { excerpt: phrase, fromTranscription: false, reason: 'nao-existe' };
  if (isTopicList(phrase)) {
    return { excerpt: phrase, fromTranscription: false, reason: 'nao-e-afirmacao' };
  }
  if (!pain?.trim()) {
    return { excerpt: phrase, fromTranscription: false, reason: 'indisponivel' };
  }
  return judgeCandidates(pain, phrase, transcription, [{ id: candidateId(0), text: original }]);
}

async function judgeCandidates(
  pain: string,
  phrase: string,
  transcription: string,
  candidates: EvidenceCandidate[],
  signal?: AbortSignal
): Promise<AnchorResult> {
  const unconfirmed = { excerpt: phrase, fromTranscription: false };
  if (!candidates.length) return { ...unconfirmed, reason: 'sem-candidatos' };

  let selection;
  try {
    selection = await selectEvidence(pain, candidates, { signal });
  } catch {
    return { ...unconfirmed, reason: 'indisponivel' };
  }

  if (selection.kind === 'unavailable') return { ...unconfirmed, reason: 'indisponivel' };
  if (selection.kind === 'none') return { ...unconfirmed, reason: selection.reason };

  const picked = candidates.find((c) => c.id === selection.candidateId);
  const original = picked?.text === selection.text
    ? localizarTrechoLiteral(selection.text, transcription)
    : null;
  if (!original) return { ...unconfirmed, reason: 'nao-existe' };
  return { excerpt: original, fromTranscription: true };
}
