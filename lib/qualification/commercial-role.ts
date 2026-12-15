import { speakerLabel, type StoredSpeakerSide } from '@/lib/conversations/speaker-sides-store';
import type { QualificationInput, screenConversation } from '@/lib/qualification/engine';

type Side = StoredSpeakerSide['side'];
type Signal = NonNullable<ReturnType<typeof screenConversation>>;
export type CommercialRole = {
  author: Side;
  basis: 'rotulo' | 'registro' | 'falas' | 'classificador' | 'conflito' | 'ausente';
  warning?: 'relato' | 'compra' | 'insumo' | 'execucao' | 'encerrada' | 'oferta';
};

function fold(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const PROVIDER = /(?:^|[.!?] )(?:(?:consultoria|consultora?|fornecedora?):|(?:eu )?sou (?:da consultoria|consultora?)\b|(?:nos )?somos (?:da|uma) consultoria\b|(?:aqui )?na (?:nossa )?consultoria\b(?! atual))/;

function lineInfo(line: string) {
  const marked = line.trim().match(/^((?:Speaker|Locutor)\s+\d+):\s*/i);
  const content = fold(line.trim().slice(marked?.[0].length ?? 0));
  const label = marked ? speakerLabel(marked[1]) : null;
  const role = /^(?:cliente|contratante|comprador):/.test(content) ? 'cliente' :
    PROVIDER.test(content) ? 'consultoria' : null;
  return { label, role, content } as const;
}

const REPORTED = /\b(?:eles?|elas?|clientes?|diretor(?:a|es|as)?|gestor(?:a|es|as)?|gerentes?|comprador(?:a|es|as)?|fornecedor(?:a|es|as)?|pessoal|equipe)\b.{0,38}\b(?:falou|falaram|falava|disse|disseram|pediu|pediram|repetiu|repetiram|perguntou|perguntaram|escreveu|escreveram|mandou|mandaram|solicitou|solicitaram|respondeu|responderam)\b|\b(?:vou ler|estou lendo|vou repetir|vou citar) (?:a |uma )?(?:mensagem|pergunta|fala|solicitacao)\b/;
// Aspas em um título de curso após o pedido não tornam o pedido um relato.
const QUOTED = /(?:^|[:,] )["“«‘]|["“«‘]\s*(?:podem?|poderiam?|mand\w*|envi\w*|precis\w*|quer\w*|quero|quanto|qual|por favor)\b/;
const OWN_OFFER = /\b(?:posso|vamos|vou|podemos|querem? que eu) (?:te |lhe |lhes |para voces? )?(?:mandar|enviar|preparar|oferecer|encaminhar|apresentar|montar)\b/;

// Evidências independentes da frase sinalizada. Uma pergunta, a ordem de fala
// ou uma menção a proposta não identificam quem presta o serviço.
const client = [
  /\b(?:aqui na (?:nossa )?(?:empresa|fabrica|unidade|planta)|nossa (?:planta|fabrica|operacao|unidade))\b/,
  /\b(?:temos|a gente tem|nos temos|somos)\b.{0,35}\b(?:funcionarios|colaboradores|empregados|unidades|plantas)\b/,
  /\b(?:nosso (?:setor|time) de compras|nossa (?:diretoria|area de compras)|precisamos contratar|queremos contratar)\b/,
];
const consultant = [
  /\b(?:nossa metodologia|nosso metodo|nossa abordagem|nosso trabalho de consultoria)\b/,
  /\b(?:a gente|nos|eu) (?:atende|atendemos|atendo|trabalha|trabalhamos|trabalho) (?:hoje )?(?:com |para )?(?:outras empresas|varias empresas|outros clientes)\b/,
  /\b(?:nos oferecemos|oferecemos|ministramos|a gente oferece|podemos oferecer|podemos ajudar voces)\b/,
];

export function participantRole(
  lines: string[], speaker: string, sides: QualificationInput['sides'],
  target?: { line: number; before: string },
): CommercialRole {
  const labels = new Set<Side>();
  const evidence = { cliente: new Set<string>(), consultoria: new Set<string>() };
  const acts = { cliente: new Set<number>(), consultoria: new Set<number>() };
  let reported = false;
  for (let i = 0; i < lines.length; i++) {
    const { label, role, content } = lineInfo(lines[i]);
    if (!content) continue;
    if (label !== speaker) {
      reported = false;
      continue;
    }
    const continuation = reported;
    reported = REPORTED.test(content.slice(-180));
    if (continuation || REPORTED.test(content)) continue;
    if (role) labels.add(role);
    // Uma linha do Plaud pode conter várias frases. No turno do alerta,
    // considerar apenas frases já concluídas antes da frase em avaliação.
    const independent = i === target?.line ? lineInfo(target.before).content : content;
    const sentences = independent.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      if (/[“”"]|\b(?:nao|se fosse|imagine)\b/.test(sentence)) continue;
      for (const side of ['cliente', 'consultoria'] as const) {
        const rules = side === 'cliente' ? client : consultant;
        rules.forEach((rule, j) => {
          if (rule.test(sentence)) {
            evidence[side].add(independent);
            acts[side].add(j);
          }
        });
      }
    }
  }

  const explicit = labels.size > 0;
  const saved = sides[speaker] === 'consultora' ? 'consultoria' : sides[speaker];
  if (saved === 'cliente' || saved === 'consultoria') labels.add(saved);
  if (!explicit) {
    for (const side of ['cliente', 'consultoria'] as const) {
      if (evidence[side].size >= 2 && acts[side].size >= 2) labels.add(side);
    }
  }
  if (labels.size > 1) return { author: 'indeterminado', basis: 'conflito' };
  if (saved === 'indeterminado' && !explicit) return { author: 'indeterminado', basis: 'ausente' };
  const [author] = labels;
  if (!author) return { author: 'indeterminado', basis: 'ausente' };
  return { author, basis: explicit ? 'rotulo' : saved === author ? 'registro' : 'falas' };
}

// Preservar a pista e seu intervalo. Atribuição e ressalvas não alteram o
// resultado lexical, C2, N1 ou o estado de uma oportunidade.
export function assessCommercialRole(
  transcription: string, signal: Signal, sides: QualificationInput['sides'] = {},
): CommercialRole {
  const [start, end] = signal.span;
  const lines = transcription.split('\n');
  const index = transcription.slice(0, start).split('\n').length - 1;
  const target = lineInfo(lines[index]);
  const preceding = transcription.slice(transcription.lastIndexOf('\n', start - 1) + 1, start);
  const before = preceding.split(/(?<=[.!?])\s+/).slice(0, -1).join(' ');
  const role: CommercialRole = target.label ? participantRole(lines, target.label, sides, { line: index, before })
    : target.role ? { author: target.role, basis: 'rotulo' } : { author: 'indeterminado', basis: 'ausente' };
  const quote = fold(transcription.slice(start, end));
  const prefix = fold(preceding.slice(-180));
  const previous = lineInfo(lines.slice(0, index).findLast(line => line.trim()) ?? '');
  const continuation = target.label && target.label === previous.label && REPORTED.test(previous.content.slice(-180));
  const after = fold(transcription.slice(end, end + 600));
  let warning: CommercialRole['warning'];
  if (continuation || REPORTED.test(prefix + ' ' + quote) || QUOTED.test(quote) || /[“"«‘]$/.test(prefix)) {
    // O papel de quem narra não permite atribuir a solicitação citada.
    return { author: 'indeterminado', basis: 'ausente', warning: 'relato' };
  } else if (!/\b(?:nao sei se|talvez|se ja|com outro fornecedor)\b/.test(after) &&
      /\b(?:ja (?:assinamos|fechamos|contratamos) (?:o contrato|com voces?|esse servico)|contrato (?:ja )?assinado|proposta (?:ja )?aceita)\b/.test(after)) {
    warning = 'encerrada';
  } else if (/\b(?:nota fiscal|faturamento|medicao do contrato|emitir a fatura|contrato vigente)\b/.test(quote)) {
    warning = 'execucao';
  } else if (OWN_OFFER.test(quote)) {
    warning = 'oferta';
  } else if (signal.cue === 'pedido') {
    if (/\b(?:preparar|montar|fazer|elaborar) (?:a )?nossa (?:oferta|proposta)\b/.test(quote)) warning = 'insumo';
    else if (role.author === 'consultoria') warning = 'compra';
  }
  return warning ? { ...role, warning } : role;
}
