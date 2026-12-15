import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';
import { normalizePlaudFileId } from '@/lib/conversations/identity';

const id = z.string().trim().min(1);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const signature = z.strictObject({
  meetingId: id, recordingId: id.nullable(), revision: hash, normalized: hash,
});
const snapshot = z.strictObject({
  previous: z.array(signature).min(1),
  current: z.array(signature.extend({ type: id, status: id })).min(1),
});
const batch = z.array(z.strictObject({ meetingId: id, transcription: z.string().min(1) })).min(1);

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

// Calcular sempre antes do mascaramento. A revisão exata detecta recortes.
// A segunda assinatura reencontra a mesma fala sob outra diarização.
export function meetingFingerprint(transcription: string) {
  const content = transcription.replace(/^\s*(?:speaker|locutor)\s+\d+\s*:/gim, '')
    .normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!content) throw new Error('Transcrição sem conteúdo.');
  return { revision: sha256(transcription), normalized: sha256(content) };
}

// Conferência local contra um inventário independente. Nenhum texto ou ID
// individual deve aparecer no resultado ou nas mensagens de erro.
export function checkMeetingHoldout(input: unknown, inventory: unknown) {
  const rows = batch.parse(input);
  const { previous, current } = snapshot.parse(inventory);
  const sources = new Map(current.map(row => [row.meetingId, row]));
  if (sources.size !== current.length) throw new Error('Reunião repetida no inventário atual.');
  const seen = new Set<string>();
  function keys(row: z.infer<typeof signature>) {
    const result = ['meeting/' + row.meetingId, 'hash/' + row.revision, 'content/' + row.normalized];
    if (row.recordingId) result.push('plaud/' + normalizePlaudFileId(row.recordingId));
    return result;
  }
  // Uma reunião antiga pode ganhar novo texto e esse texto pode reaparecer
  // em outra gravação. Propagar os vínculos mesmo por fontes fora do lote.
  const links = new Map<string, string[]>();
  for (const row of current) {
    const identities = keys(row);
    for (const key of identities) {
      const neighbors = links.get(key) ?? [];
      neighbors.push(...identities);
      links.set(key, neighbors);
    }
  }
  function mark(identities: string[]) {
    const pending = [...identities];
    while (pending.length) {
      const key = pending.pop()!;
      if (seen.has(key)) continue;
      seen.add(key);
      for (const neighbor of links.get(key) ?? []) {
        if (!seen.has(neighbor)) pending.push(neighbor);
      }
    }
  }
  for (const row of previous) mark(keys(row));
  const revisions = [];
  for (const row of rows) {
    const source = sources.get(row.meetingId);
    if (!source || source.status !== 'processado' || !isMiningEligibleConversationType(source.type) ||
        source.type === 'informal' || source.type === 'reuniao_interna') {
      throw new Error('Reunião ausente ou inelegível para análise contextual.');
    }
    const { revision, normalized } = meetingFingerprint(row.transcription);
    if (revision !== source.revision || normalized !== source.normalized) {
      throw new Error('A entrada diverge da transcrição integral do inventário.');
    }
    const identities = keys(source);
    if (identities.some(key => seen.has(key))) throw new Error('Reunião já utilizada ou duplicada.');
    mark(identities);
    revisions.push(revision);
  }
  return { meetings: rows.length, batch: sha256(JSON.stringify(revisions)) };
}
