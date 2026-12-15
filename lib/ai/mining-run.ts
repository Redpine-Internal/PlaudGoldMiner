import { createHash, randomUUID } from 'node:crypto';
import { sql, inArray, eq, asc, getTableColumns } from 'drizzle-orm';
import { db } from '@/lib/db';
import { conversations, opportunitySources, opportunities } from '@/lib/db/schema';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Conversation = typeof conversations.$inferSelect;
export type Receipt = { sources: Record<string, string[]>; groups?: number;
  coverage?: { eligible: number; selected: number; material: 'transcricao' | 'resumo'; mode: string; completedAt: string };
};
export class MiningConflict extends Error {}

export function revision(input: unknown) {
  return createHash('sha256').update(JSON.stringify(['mining-v1', input])).digest('hex');
}

// A view tem triggers INSTEAD OF. Trave as linhas físicas em ordem estável,
// inclusive quando duas seleções diferentes compartilham parte das reuniões.
export async function lockConversations(tx: Transaction, ids: string[]) {
  const locked = await tx.execute(sql`SELECT id FROM meetings
    WHERE id IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`,`)}) ORDER BY id FOR UPDATE`);
  const rows = await tx.select({
    ...getTableColumns(conversations), dateText: sql<string>`${conversations.date}::text`,
  }).from(conversations)
    .where(inArray(conversations.id, ids)).orderBy(asc(conversations.id));
  if (locked.rowCount !== ids.length || rows.length !== ids.length ||
      rows.some(c => !isMiningEligibleConversationType(c.type))) {
    throw new MiningConflict('A seleção mudou. Confira a classificação das conversas.');
  }
  return rows;
}

async function receiptIntact(tx: Transaction, receipt: Receipt, publishing = false) {
  const ids = Object.keys(receipt.sources);
  if (!ids.length) return true;
  const rows = await tx.select({ id: opportunities.id, source: opportunitySources.conversationId })
    .from(opportunities).leftJoin(opportunitySources, eq(opportunities.id, opportunitySources.opportunityId))
    .where(inArray(opportunities.id, ids));
  // Uma exclusão manual do negócio deve permanecer. Já um vínculo ausente
  // em um negócio existente precisa ser recuperado.
  const links = new Set(rows.map(row => `${row.id}/${row.source}`));
  const existing = new Set(rows.map(row => row.id));
  return ids.every(id => (!publishing && !existing.has(id)) ||
    receipt.sources[id].every(source => links.has(`${id}/${source}`)));
}

type Attempt<T> = { success: true; data: T } | { success: false; error: { code: string; message: string } };

export async function runMining<T, R>(options: {
  key: string;
  generate: () => Promise<Attempt<T>>;
  validate: (tx: Transaction) => Promise<Conversation[]>;
  publish: (tx: Transaction, rows: Conversation[], data: T) => Promise<{ value: R; receipt: Receipt }>;
  replay: (tx: Transaction, rows: Conversation[], receipt: Receipt) => Promise<R | null>;
}): Promise<Attempt<R>> {
  const { key, generate, validate, publish, replay } = options;
  const owner = randomUUID();
  const conflict = () => new MiningConflict('Já existe uma análise desta seleção em andamento. Tente novamente em instantes.');
  const cached = await db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO app_mining_runs (run_key, owner_id, expires_at)
      VALUES (${key}, ${owner}, now() + interval '30 minutes') ON CONFLICT DO NOTHING`);
    const { rows: [run] } = await tx.execute<{ receipt: Receipt | null; available: boolean }>(
      sql`SELECT receipt, owner_id = ${owner} OR expires_at <= now() AS available
          FROM app_mining_runs WHERE run_key = ${key} FOR UPDATE`);
    if (!run || (!run.receipt && !run.available)) throw conflict();
    const rows = await validate(tx);
    if (run.receipt) {
      const value = await replay(tx, rows, run.receipt);
      if (value !== null && await receiptIntact(tx, run.receipt)) return value;
    }
    await tx.execute(sql`UPDATE app_mining_runs SET owner_id = ${owner}, receipt = NULL,
      expires_at = now() + interval '30 minutes' WHERE run_key = ${key}`);
    return null;
  });
  if (cached !== null) return { success: true, data: cached };

  let published = false;
  try {
    // Não mantém conexão nem bloqueio durante a chamada ao provedor.
    const generated = await generate();
    if (!generated.success) return generated;
    const data = await db.transaction(async tx => {
      const claim = await tx.execute(sql`SELECT run_key FROM app_mining_runs
        WHERE run_key = ${key} AND owner_id = ${owner} FOR UPDATE`);
      if (!claim.rowCount) throw conflict();
      const { value, receipt } = await publish(tx, await validate(tx), generated.data);
      if (!await receiptIntact(tx, receipt, true)) throw new Error('Publicação sem todas as fontes.');
      await tx.execute(sql`UPDATE app_mining_runs SET owner_id = NULL, expires_at = NULL,
        receipt = ${JSON.stringify(receipt)}::jsonb WHERE run_key = ${key}`);
      return value;
    });
    published = true;
    return { success: true, data };
  } finally {
    if (!published) {
      await db.execute(sql`DELETE FROM app_mining_runs WHERE run_key = ${key} AND owner_id = ${owner}`)
        .catch(() => console.error('[mining] Falha ao liberar reserva. A expiração continua ativa.'));
    }
  }
}
