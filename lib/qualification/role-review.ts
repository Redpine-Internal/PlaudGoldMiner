import { classifySpeakerSides, MIN_CHARS_UTEIS, parseSpeakers, type Side } from '@/lib/ai/services/speaker-side';
import { assessCommercialRole, participantRole, type CommercialRole } from '@/lib/qualification/commercial-role';
import { screenConversation } from '@/lib/qualification/engine';
import { maskContacts } from '@/lib/qualification/mask-contacts';
import { speakerLabel } from '@/lib/conversations/speaker-sides-store';

// O campo de autoria verificada continua indeterminado numa leitura parcial.
// Consumidores que desconhecem a hipótese nunca a tratarão como confirmação.
export type RoleReview =
  | { role: CommercialRole; consulted: boolean; missing?: 'autor' | 'outro_lado'; partialAuthor?: never }
  | {
    role: CommercialRole & { author: 'indeterminado'; basis: 'ausente' };
    consulted: true;
    missing: 'outro_lado';
    partialAuthor: Exclude<Side, 'indeterminado'>;
  };

// Análise opcional de autoria. A referência é sempre a mesma frase da triagem
// local. Não enviar o resultado lexical, notas, títulos ou hipóteses de negócio.
export async function reviewCommercialRole(
  transcription: string, sides: Record<string, Side>, signal?: AbortSignal,
): Promise<RoleReview | null> {
  const cue = screenConversation(transcription);
  if (!cue) return null;
  const role = assessCommercialRole(transcription, cue, sides);
  const local = { role, consulted: false };
  if (role.warning === 'relato') return local;
  if (role.basis !== 'ausente' && role.basis !== 'falas') return local;
  const start = cue.span[0];
  const prefix = transcription.slice(transcription.lastIndexOf('\n', start - 1) + 1, start);
  const match = /^\s*((?:Speaker|Locutor)\s+\d+):/i.exec(prefix);
  if (!match) return local;
  const author = speakerLabel(match[1]);
  if (sides[author] === 'indeterminado') return local;
  const speakers = parseSpeakers(transcription)
    .filter(s => /^(Speaker|Locutor) \d+$/.test(s.label))
    .map(s => ({ label: s.label, utterances: s.utterances.map(maskContacts) }));
  // Evitar classificação isolada, painéis grandes e chamadas sem fala útil
  // do autor. O classificador limita a amostra de cada participante.
  const usable = speakers.filter(s => s.utterances.join(' ').length >= MIN_CHARS_UTEIS);
  if (usable.length < 2 || usable.length > 6 || !usable.some(s => s.label === author)) return local;

  signal?.throwIfAborted();
  const classified = await classifySpeakerSides(usable, { signal });
  if (!classified.success) throw new Error('Verificação de autoria indisponível.');
  const side = classified.sides.find(s => s.label === author)?.side;
  const unknown = { ...role, author: 'indeterminado', basis: 'ausente' } as const;
  if (!side || side === 'indeterminado') {
    return { role: unknown, consulted: true, missing: 'autor' };
  }
  const checked = assessCommercialRole(transcription, cue, { ...sides, [author]: side });
  if (checked.basis === 'conflito') return { role: checked, consulted: true };

  const opposite = side === 'cliente' ? 'consultoria' : 'cliente';
  const lines = transcription.split('\n');
  let unresolved = false;
  let conflict = false;
  for (const s of classified.sides) {
    if (s.label === author) continue;
    const known = participantRole(lines, s.label, sides);
    if (sides[s.label] === 'indeterminado' || known.basis === 'conflito' ||
        (s.side !== 'indeterminado' && known.basis !== 'ausente' && known.author !== s.side)) {
      conflict = true;
      continue;
    }
    if (s.side === opposite) {
      return { role: { ...checked, basis: 'classificador' }, consulted: true };
    }
    // O serviço também devolve indeterminado em caso de pontuação inválida.
    // Um dado inválido ou ausente não sustenta uma inferência parcial.
    if (!Number.isFinite(s.score) || s.score < 0 || s.score > 2 ||
        !Number.isFinite(s.confidence) || s.confidence <= 0 || s.confidence > 1) {
      conflict = true;
    } else if (s.side === 'indeterminado' && known.author !== side) {
      unresolved = true;
    }
  }
  const uncertain = { ...unknown, ...(checked.warning && { warning: checked.warning }) };
  const compatible = !checked.warning || (side === 'consultoria' &&
    (checked.warning === 'oferta' || checked.warning === 'compra'));
  if (unresolved && !conflict && compatible) {
    return { role: uncertain, consulted: true, missing: 'outro_lado', partialAuthor: side };
  }
  return { role: uncertain, consulted: true, missing: 'outro_lado' };
}
