import { commercialCue, rejectsAction, retractsAction } from '@/lib/qualification/commercial-signals';
import { localizarTrechoLiteral } from '@/lib/ai/excerpt-provenance';
import { MAX_INDETERMINATE_SHARE, speakerLabel } from '@/lib/conversations/speaker-sides-store';

type Side = 'cliente' | 'consultoria' | 'indeterminado';
export type QualificationInput = {
  title: string;
  pain: string;
  transcription: string;
  excerpt?: string | null;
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
  C4: 'O cliente assumiu um próximo passo para resolver a demanda, com data e participante definidos?',
  C5: 'O cliente perguntou sobre o processo de contratação?',
  D1: 'O cliente declarou ter autoridade para decidir a contratação?',
  D2: 'O cliente identificou outras pessoas envolvidas na decisão?',
  D3: 'O cliente identificou um defensor interno da solução?',
  D4: 'O cliente descreveu como a decisão será tomada?',
  E1: 'Foi mencionado um concorrente para a mesma demanda?',
  E2: 'Houve uma objeção de preço?',
  E3: 'Houve adiamento sem data para retomar a decisão?',
  N1: 'Existe negociação comercial concreta em andamento com a consultoria, inclusive pedido de proposta, revisão de preço ou comparação ativa de fornecedores?',
  G1: 'A demanda é pontual e de escopo fechado, como um curso ou laudo específico?',
  G2: 'Houve diálogo com participação substantiva dos dois lados, além de saudações ou confirmações breves?',
};

type Answers = Partial<Record<string, string>>;
export type Qualification = {
  category: string;
  sampled?: boolean;
  /** Pista da conversa, independente da hipótese de dor. Nunca promove a categoria. */
  requestLinked?: boolean;
  proposalSpan?: [number, number];
  attribution: 'marcado' | 'inferido' | 'ausente';
  answers: Answers;
  modality: 'pontual' | 'consultivo';
  trigger: boolean;
  intent: boolean;
};

type Turn = { text: string; side: Side; speaker: string | null };
const MARKER = /^((?:Speaker|Locutor)\s+\d+):\s*/i;
const SIDE_INDEPENDENT = new Set(['A2', 'A3', 'B1', 'B2', 'B3', 'E1', 'E2', 'E3', 'N1']);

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
    const marker = line.match(MARKER);
    const speaker = marker && speakerLabel(marker[1]);
    const side = !marked ? inferredSide(line)
      : speaker ? input.sides[speaker] ?? 'indeterminado' : 'indeterminado';
    const text = line.slice(marker?.[0].length ?? 0).trim();
    total += text.length;
    if (side === 'indeterminado') unresolved += text.length;
    // Preservar frases inteiras, inclusive negações, dentro do mesmo turno.
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      if (sentence) turns.push({
        text: sentence, side: side === 'consultora' ? 'consultoria' : side,
        speaker: marked ? speaker : side === 'indeterminado' ? null : side,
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
const REQUESTS = new Set(['C2', 'C3', 'C5', 'N1']);

function admissible(key: string, turn: Turn, attribution: Qualification['attribution']) {
  const text = turn.text;
  if (key === 'G2') return !!turn.speaker && substantive(turn);
  // Marcadores de confirmação no fim de um relato não o tornam uma
  // pergunta de diagnóstico. Não estender essa exceção a intenção ou autoridade.
  const reported = key === 'A1' && /,\s*(?:né|entendeu|sabe)\?$/iu.test(text) &&
    !/^(?:será|como|por que|qual|quando|vocês?|onde|quem)(?=\s|[,.!?]|$)/iu.test(text) && !text.slice(0, -1).includes('?');
  if (text.includes('?') && !REQUESTS.has(key) && !reported) return false;
  if (['C1', 'C2', 'C4'].includes(key) && rejectsAction(text)) return false;
  if (key === 'N1' && (rejectsAction(text) || retractsAction(text))) return false;
  if (SIDE_INDEPENDENT.has(key)) return true;
  // Um interlocutor sem papel não apaga um pedido de um cliente identificado.
  // A atribuição global continua obrigatória para inferir dor e intenção.
  if (turn.side !== 'cliente' || (attribution === 'ausente' && key !== 'C2')) return false;
  if (attribution === 'inferido' && (key === 'A5' || key === 'D1')) return false;
  // "Não temos controle" pode ser dor, "não temos problema" não a comprova.
  if (key === 'A1' && DENIED_PAIN.test(text)) return false;
  return true;
}

// Em fala fragmentada, o objeto e a instrução podem estar em frases
// distintas. Exigir o mesmo turno e preservar todo o intervalo literal.
function requestEvidence(transcription: string, turns: Turn[], index: number) {
  const action = turns[index].text;
  if (commercialCue(action) === 'pedido') return action;
  if (!/\b(?:quero|preciso|queremos|precisamos|peço)\s+que\s+voc[eê]s?\s+(?:faça|prepare|envie|mande)/i.test(action)) return;
  // A frase pode terminar suspensa e nomear o objeto logo em seguida.
  const next = turns[index + 1];
  if (next && next.speaker === turns[index].speaker &&
      /\b(?:faça|prepare|envie|mande)(?:m)?(?: isso)?[.!…]+$/i.test(action) &&
      !rejectsAction(next.text) && !retractsAction(next.text) && commercialCue(next.text) === 'pedido') {
    const interval = action + ' ' + next.text;
    const literal = interval.length <= 600 && localizarTrechoLiteral(interval, transcription);
    if (literal && !/[\r\n]/.test(literal)) return literal;
  }
  for (let i = index - 1; i >= Math.max(index - 2, 0); i--) {
    const prior = turns[i];
    if (prior.speaker !== turns[index].speaker || rejectsAction(prior.text) || retractsAction(prior.text)) break;
    if (commercialCue(prior.text) !== 'pedido') continue;
    const interval = turns.slice(i, index + 1).map(t => t.text).join(' ');
    const literal = interval.length <= 600 && localizarTrechoLiteral(interval, transcription);
    if (literal && !/[\r\n]/.test(literal)) return literal;
  }
}

/** Revalidar a frase completa contra o original antes de compor qualquer sinal. */
export function composeQualification(input: QualificationInput, proposed: Answers, linkedRequest?: string): Qualification {
  const { turns, attribution, dialogue } = readTurns(input);
  const answers: Answers = {};
  // Uma desistência do cliente invalida sinais anteriores. Um novo pedido
  // explícito após a desistência pode reabrir a conversa.
  const withdrawn = turns.findLastIndex(t => t.side !== 'consultoria' && retractsAction(t.text));
  for (const key of Object.keys(QUESTIONS)) {
    const text = proposed[key];
    if (!text) continue;
    if (key === 'G2' && (!dialogue || attribution === 'ausente')) continue;
    const turn = turns.find((candidate) => candidate.text === text);
    if (!turn || !admissible(key, turn, attribution)) continue;
    if (key === 'C2' && attribution === 'ausente' &&
        (!turn.speaker || !/^(?:Speaker|Locutor)\s+\d+$/i.test(turn.speaker) || input.sides[turn.speaker] !== 'cliente')) continue;
    if (['C1', 'C2', 'C4', 'N1'].includes(key) && turns.indexOf(turn) <= withdrawn) continue;
    const evidence = key === 'C2' ? requestEvidence(input.transcription, turns, turns.indexOf(turn)) : text;
    if (!evidence) continue;
    const original = localizarTrechoLiteral(evidence, input.transcription);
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
  // Prazo e consequência medem urgência. O pedido precisa estar vinculado
  // à mesma dor para contar como ação. Sem vínculo continua visível na fonte.
  const requestLinked = Boolean(attribution !== 'ausente' && answers.C2 &&
    answers.C2 === proposed.C2 && proposed.C2 === linkedRequest);
  // O mesmo pedido não pode contornar o teste de escopo como C1 ou C4.
  for (const key of ['C1', 'C4']) {
    const text = answers[key];
    if (text && (text === proposed.C2 || commercialCue(text)) && !(requestLinked && text === answers.C2)) delete answers[key];
  }
  const intent = Boolean(answers.G2 && answers.A1 && (answers.C1 || requestLinked || answers.C4));

  function category() {
    if (attribution === 'ausente') return 'sem_atribuicao';
    if (!answers.G2) return 'exposicao';
    if (!answers.A1) return 'mencao';
    if (intent) return trigger ? 'intencao_com_gatilho' : 'intencao';
    if (deep) return trigger ? 'dor_profunda_com_gatilho' : 'dor_profunda';
    return 'dor';
  }
  // A busca lexical isolada permanece apenas como pista no detalhe.
  const proposalSpan = answers.N1 || answers.C2 ? undefined
    : findProposal(input.transcription, turns.slice(withdrawn + 1))?.span;
  return { category: category(), attribution, answers, modality, trigger, intent,
    ...(answers.C2 ? { requestLinked } : {}),
    ...(proposalSpan ? { proposalSpan } : {}) };
}

// Sinal de acompanhamento separado das respostas. Uma proposta em negociação
// pode se referir a outro serviço da mesma conversa ou à continuidade de um projeto.
export function screenConversation(transcription: string) {
  const { turns } = readTurns({ transcription, title: '', pain: '', sides: {} });
  const last = turns.findLastIndex(t => retractsAction(t.text));
  return findProposal(transcription, turns.slice(last + 1));
}

function findProposal(transcription: string, turns: Turn[]) {
  let mention: [number, number] | undefined;
  for (const { text } of turns) {
    const cue = commercialCue(text);
    if (!cue || !localizarTrechoLiteral(text, transcription)) continue;
    const start = transcription.indexOf(text);
    if (start < 0) continue;
    const span: [number, number] = [start, start + text.length];
    if (cue === 'pedido') return { cue, span };
    mention ??= span;
  }
  return mention ? { cue: 'mencao' as const, span: mention } : undefined;
}
