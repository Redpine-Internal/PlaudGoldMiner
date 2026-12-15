import { opportunityIdentity } from '@/lib/ai/opportunity-identity';
import { and, eq, inArray, or } from 'drizzle-orm';
import { opportunities, opportunitySources } from '@/lib/db/schema';
import { marcarTrechoVerificado } from '@/lib/ai/excerpt-provenance';
import type { BatchOpportunity } from '@/lib/ai/services/opportunity-batch-analyzer';
import type { Conversation, Receipt, Transaction } from '@/lib/ai/mining-run';

type Opportunity = typeof opportunities.$inferSelect;

// Os chamadores já bloquearam e revalidaram as reuniões na mesma transação.
export async function publishOpportunities(tx: Transaction, rows: Conversation[], items: BatchOpportunity[]) {
  const originals = new Map(rows.map(row => [row.id, row.transcription ?? '']));
  const created: Opportunity[] = [];
  const published: Opportunity[] = [];
  const receipt: Receipt = { sources: {} };
  let skipped = 0;
  let expanded = 0;

  for (const item of items) {
    const sources = new Map(item.sources.filter(s => originals.has(s.conversationId))
      .map(s => [s.conversationId, s]));
    if (sources.size < Math.min(2, rows.length)) continue;
    const ids = [...sources.keys()];
    // A mesma oferta pode ganhar fontes novas. Título sozinho não comprova
    // identidade. Exigimos também dor, tipo e ao menos uma origem em comum.
    const overlapping = await tx.select().from(opportunities).where(and(
      eq(opportunities.type, item.type),
      or(inArray(opportunities.conversationId, ids), inArray(opportunities.id,
        tx.select({ id: opportunitySources.opportunityId }).from(opportunitySources)
          .where(inArray(opportunitySources.conversationId, ids))))
    )).orderBy(opportunities.id).for('update');

    const key = opportunityIdentity(item);
    const candidates = overlapping.filter(row => opportunityIdentity(row) === key);
    let target: Opportunity | undefined = candidates.length === 1 ? candidates[0] : undefined;
    if (!target) {
      const [row] = await tx.insert(opportunities).values({
        id: crypto.randomUUID(), conversationId: ids[0], title: item.title,
        pain: item.pain, context: item.context, type: item.type,
        subtype: item.subtype?.trim() || null, score: item.score, status: 'nova',
      }).returning();
      target = row;
      created.push(row);
    }
    const opportunityId = target.id;
    const added = await tx.insert(opportunitySources).values([...sources.values()].map(src => ({
      id: crypto.randomUUID(),
      opportunityId,
      conversationId: src.conversationId,
      excerpt: marcarTrechoVerificado(src.excerpt, originals.get(src.conversationId)!, src.fromTranscription),
    }))).onConflictDoNothing({
      target: [opportunitySources.opportunityId, opportunitySources.conversationId],
    }).returning({ id: opportunitySources.id });
    if (candidates.length === 1) {
      if (added.length) expanded++;
      else skipped++;
    }
    published.push(target);
    receipt.sources[opportunityId] = [...new Set([...(receipt.sources[opportunityId] ?? []), ...ids])];
  }
  return { created, published, expanded, skipped, receipt };
}
