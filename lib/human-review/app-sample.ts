import { z } from 'zod';
import { prepare } from '@/lib/human-review';
import { qualificationSource } from '@/lib/qualification/query';

// Mesma seleção e revisão do serviço. O manifesto é privado e não contém
// transcrições. IDs devem usar a mesma pseudonimização em todos os lotes.
export function appSourcesSql() {
  return `SELECT o.id, src.id AS "meetingId", src.revision AS "sourceRevision"
    FROM app_opportunities o
    CROSS JOIN LATERAL (${qualificationSource('o')}) src
    WHERE o.status IS DISTINCT FROM 'descartada'
    ORDER BY o.id`;
}

const id = z.string().trim().min(1);
const source = z.object({ id, meetingId: id, sourceRevision: z.string().regex(/^[0-9a-f]{32}$/) });
const manifest = z.strictObject({
  sources: z.array(source.strict()).min(1),
  seenMeetings: z.array(id),
  seenOpportunities: z.array(id),
});

/** Bloqueia o lote inteiro. Nunca excluir silenciosamente uma fonte difícil
 * nem escolher uma reunião alternativa para completar o tamanho solicitado. */
export function checkAppSources(input: unknown, inventory: unknown) {
  const rows = z.array(source).min(1).parse(input);
  const snapshot = manifest.parse(inventory);
  const sources = new Map(snapshot.sources.map(s => [s.id, s]));
  if (sources.size !== snapshot.sources.length) throw new Error('Oportunidade repetida no manifesto.');
  const seenMeetings = new Set(snapshot.seenMeetings);
  const seenOpportunities = new Set(snapshot.seenOpportunities);
  let mismatch = 0, outdated = 0, reused = 0;
  for (const row of rows) {
    const current = sources.get(row.id);
    if (!current || current.meetingId !== row.meetingId) mismatch++;
    else if (current.sourceRevision !== row.sourceRevision) outdated++;
    if (seenMeetings.has(row.meetingId) || seenOpportunities.has(row.id)) reused++;
  }
  if (mismatch || outdated || reused) {
    throw new Error(`Lote incompatível. Fontes divergentes: ${mismatch}. Revisões antigas: ${outdated}. Casos já usados: ${reused}.`);
  }
}

export function prepareAppSample(input: unknown, inventory: unknown, size: number, seed?: string, cutoff?: string) {
  checkAppSources(input, inventory);
  return prepare(input, size, seed, cutoff);
}
