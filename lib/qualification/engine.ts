import { localizarTrechoLiteral } from '@/lib/ai/excerpt-provenance';
import { MAX_INDETERMINATE_SHARE } from '@/lib/conversations/speaker-sides-store';

type Side = 'cliente' | 'consultoria' | 'indeterminado';
export type QualificationInput = {
  title: string;
  pain: string;
  transcription: string;
  sides: Record<string, Side | 'consultora'>;
};

export const CATEGORY_LABELS: Record<string, string> = {
  exposicao: 'Diálogo não confirmado',
  sem_atribuicao: 'Sem atribuição de falante',
  mencao: 'Menção sem dor própria observada',
  intencao_com_gatilho: 'Intenção com gatilho',
  intencao: 'Intenção de resolver',
  dor_profunda_com_gatilho: 'Dor profunda com gatilho, sem intenção observada',
  dor_profunda: 'Dor profunda',
  dor: 'Dor relatada',
};

export const QUESTIONS: Record<string, string> = {
  A1: 'O cliente relatou um problema da própria empresa?',
  A2: 'Foi nomeada uma consequência de negócio, como multa, parada ou retrabalho?',
  A3: 'A consequência foi quantificada em valor, prazo ou volume, ainda que por faixa ou ordem de grandeza?',
  A4: 'O cliente expressou impacto pessoal, como cobrança ou responsabilidade sobre si?',
  A5: 'O cliente verbalizou uma implicação espontaneamente, sem pergunta que a induzisse?',
  B1: 'Foi citada uma data ou um prazo específico para resolver a demanda?',
  B2: 'Foi identificada uma origem externa e verificável para o prazo?',
  B3: 'Foi nomeada uma consequência de descumprir esse mesmo prazo?',
  C1: 'O cliente manifestou desejo ou intenção de resolver o problema?',
  C2: 'O cliente solicitou proposta, escopo ou orçamento?',
  C3: 'O cliente levantou o preço por iniciativa própria?',
  C4: 'Foi combinado um próximo passo com data e participante definidos?',
  C5: 'O cliente perguntou sobre o processo de contratação?',
  D1: 'O cliente declarou ter autoridade para decidir a contratação?',
  D2: 'O cliente identificou outras pessoas envolvidas na decisão?',
  D3: 'O cliente identificou um defensor interno da solução?',
  D4: 'O cliente descreveu como a decisão será tomada?',
  E1: 'Foi mencionado um concorrente para a mesma demanda?',
  E2: 'Houve uma objeção de preço?',
  E3: 'Houve adiamento sem data para retomar a decisão?',
  G1: 'A demanda é pontual e de escopo fechado, como um curso ou laudo específico?',
  G2: 'Houve diálogo com participação substantiva dos dois lados, além de saudações ou confirmações breves?',
};

type Answers = Partial<Record<string, string>>;
export type Qualification = {
  category: string;
  sampled?: boolean;
  /** Pista da conversa, independente da hipótese de dor. Nunca promove a categoria. */
  proposalSpan?: [number, number];
  attribution: 'marcado' | 'inferido' | 'ausente';
  answers: Answers;
  modality: 'pontual' | 'consultivo';
  trigger: boolean;
  intent: boolean;
};

type Turn = { text: string; side: Side; speaker: string | null };
const MARKER = /^(Speaker\s+\d+):\s*/i;
const SIDE_INDEPENDENT = new Set(['A2', 'A3', 'B1', 'B2', 'B3', 'C4', 'E1', 'E2', 'E3']);

// Sem diarização, só aceitar papéis explícitos ou a perspectiva inequívoca de
// quem compra/presta. Não propagar o papel para linhas vizinhas.
function inferredSide(line: string): Side {
  if (/^(?:cliente|contratante|comprador):/i.test(line)) return 'cliente';
  if (/^(?:consultora?|consultoria|fornecedor):/i.test(line)) return 'consultoria';
  if (/\b(?:nossa consultoria|nosso serviço de consultoria|podemos ajudar voc[eê]s)\b/i.test(line)) {
    return 'consultoria';
  }
  if (/\b(?:queremos contratar|precisamos contratar|solicitamos uma proposta|aqui na nossa (?:empresa|fábrica|operação))\b/i.test(line)) {
    return 'cliente';
  }
  return 'indeterminado';
}

export function substantive(turn: Turn) {
  return (turn.text.match(/\p{L}+/gu)?.length ?? 0) >= 4;
}

// G2 verifica participação. Não atribui ao interlocutor um lado que a
// classificação não resolveu. A1 e C1/C2 continuam exigindo fala do cliente.
export function distinctParticipants(a: Turn, b: Turn) {
  if (!a.speaker || !b.speaker || a.speaker === b.speaker) return false;
  return a.side !== b.side && (a.side === 'cliente' || b.side === 'cliente');
}

export function readTurns(input: QualificationInput) {
  const lines = input.transcription.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const marked = lines.some((line) => MARKER.test(line));
  const turns: Turn[] = [];
  let total = 0;
  let unresolved = 0;
  for (const line of lines) {
    const speaker = line.match(MARKER);
    const side = !marked ? inferredSide(line)
      : speaker ? input.sides[speaker[1]] ?? 'indeterminado' : 'indeterminado';
    const text = line.slice(speaker?.[0].length ?? 0).trim();
    total += text.length;
    if (side === 'indeterminado') unresolved += text.length;
    // Preservar frases inteiras, inclusive negações, dentro do mesmo turno.
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      if (sentence) turns.push({
        text: sentence, side: side === 'consultora' ? 'consultoria' : side,
        speaker: marked ? speaker?.[1] ?? null : side === 'indeterminado' ? null : side,
      });
    }
  }
  const sides = new Set(turns.filter(substantive).map((turn) => turn.side));
  const dialogue = sides.has('cliente') && (sides.has('consultoria') || (marked && sides.has('indeterminado')));
  // Mesmo limite de fala sem atribuição adotado na medição de FR-10.
  let attribution: Qualification['attribution'] = 'ausente';
  if (marked && total && unresolved <= total * MAX_INDETERMINATE_SHARE) attribution = 'marcado';
  if (!marked && dialogue) attribution = 'inferido';
  return { turns, attribution, dialogue };
}

const DENIED_PAIN = /\b(?:não (?:temos|há|existe|enfrentamos|é|sofremos)(?: mais)?(?: um| uma| nenhum| nenhuma)?|sem|nenhum|nenhuma) (?:problema|dificuldade|risco|dor)/i;
const DENIED_INTENT = /\b(?:não|nunca|jamais|nenhum|nenhuma|sem interesse)\b/i;
const CLOSED_OR_HYPOTHETICAL = /\b(?:recusad[ao]s?|cancelad[ao]s?|rejeitad[ao]s?|descartad[ao]s?|recusamos|cancelamos|rejeitamos|exemplo|hipotétic[ao])\b/i;
const SCOPE_UNCLEAR = /\b(?:outr[ao] (?:projeto|serviço|assunto|contrato|necessidade|demanda|empresa)|sem escopo|escopo.{0,18}(?:indefinido|em aberto|a definir|incerto|pendente|não definido))\b/i;
const REQUESTS = new Set(['C2', 'C3', 'C5']);

function admissible(key: string, turn: Turn, attribution: Qualification['attribution']) {
  const text = turn.text;
  if (key === 'G2') return !!turn.speaker && substantive(turn);
  if (text.includes('?') && !REQUESTS.has(key)) return false;
  if (['C1', 'C2', 'C4'].includes(key) &&
      (DENIED_INTENT.test(text) || CLOSED_OR_HYPOTHETICAL.test(text) || SCOPE_UNCLEAR.test(text))) return false;
  if (SIDE_INDEPENDENT.has(key)) return true;
  if (attribution === 'ausente' || turn.side !== 'cliente') return false;
  if (attribution === 'inferido' && (key === 'A5' || key === 'D1')) return false;
  // "Não temos controle" pode ser dor, "não temos problema" não a comprova.
  if (key === 'A1' && DENIED_PAIN.test(text)) return false;
  return true;
}

/** Revalidar a frase completa contra o original antes de compor qualquer sinal. */
export function composeQualification(input: QualificationInput, proposed: Answers): Qualification {
  const { turns, attribution, dialogue } = readTurns(input);
  const answers: Answers = {};
  for (const key of Object.keys(QUESTIONS)) {
    const text = proposed[key];
    if (!text) continue;
    if (key === 'G2' && (!dialogue || attribution === 'ausente')) continue;
    const turn = turns.find((candidate) => candidate.text === text);
    if (!turn || !admissible(key, turn, attribution)) continue;
    const original = localizarTrechoLiteral(text, input.transcription);
    if (original) answers[key] = original;
    if (key === 'G2' && original) {
      const other = turns.find(t => t.text === proposed.G2_other && distinctParticipants(turn, t));
      if (other && admissible('G2', other, attribution) && localizarTrechoLiteral(other.text, input.transcription)) {
        answers.G2_other = other.text;
      } else delete answers.G2;
    }
  }

  const modality = answers.G1 ? 'pontual' : 'consultivo';
  const trigger = Boolean(answers.B1 && answers.B3);
  const deep = Boolean(answers.A2 || answers.A3 || answers.A4);
  const intent = Boolean(answers.G2 && answers.A1 && (answers.C1 || answers.C2 || answers.C4 ||
    (modality === 'pontual' && trigger)));

  function category() {
    if (attribution === 'ausente') return 'sem_atribuicao';
    if (!answers.G2) return 'exposicao';
    if (!answers.A1) return 'mencao';
    if (intent) return trigger ? 'intencao_com_gatilho' : 'intencao';
    if (deep) return trigger ? 'dor_profunda_com_gatilho' : 'dor_profunda';
    return 'dor';
  }
  const proposalSpan = findProposal(input.transcription, turns);
  return { category: category(), attribution, answers, modality, trigger, intent,
    ...(proposalSpan ? { proposalSpan } : {}) };
}

// Sinal de acompanhamento separado das respostas. Uma proposta em negociação
// pode se referir a outro serviço da mesma conversa ou à continuidade de um projeto.
function findProposal(transcription: string, turns: Turn[]): [number, number] | undefined {
  for (const { text } of turns) {
    if (text.length > 600 || DENIED_INTENT.test(text) || CLOSED_OR_HYPOTHETICAL.test(text)) continue;
    const comparison = /\b(?:conversando|negociando|cotando|comparando|avaliando)\b.{0,60}\b(?:outras consultorias|fornecedores|outros prestadores)\b/i.test(text);
    const proposal = /\b(?:propostas?|cotação|orçamento comercial)\b/i.test(text) &&
      /\b(?:comercial|envi\w*|mand\w*|receb\w*|prepar\w*|solicit\w*|aguard\w*|fech\w*|apresent\w*|fa[çz]\w*|elabor\w*)\b/i.test(text);
    const request = /\b(?:encaminh\w*|envi\w*|mand\w*|solicit\w*|precis[oa]|precisamos|aguard\w*)\b.{0,45}\b(?:escopo|orçamento|cotação)\b/i.test(text);
    if (!comparison && !proposal && !request) continue;
    if (!localizarTrechoLiteral(text, transcription)) continue;
    const start = transcription.indexOf(text);
    return [start, start + text.length];
  }
}
