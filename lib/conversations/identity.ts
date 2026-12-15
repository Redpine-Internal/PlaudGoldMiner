import { and, eq, ne, or, sql } from 'drizzle-orm';
import { conversations } from '@/lib/db/schema';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isPlaudLink = (id: string) => /^(?:of_)?[0-9a-f]{32}$/i.test(id);

/** O prefixo pertence ao protocolo Plaud. Nunca normalize IDs de Drive ou uploads. */
export function normalizePlaudFileId(id: string) {
  return id.replace(/^of_/, '');
}

export function plaudIdentity(id: string) {
  return and(
    eq(conversations.source, 'plaud'),
    // A view projeta origens externas desconhecidas como Plaud. Confira a origem física.
    sql`EXISTS (SELECT 1 FROM meetings identity_meeting
      WHERE identity_meeting.id = conversations.id
        AND identity_meeting.source IN ('plaud','plaud-mcp'))`,
    sql`regexp_replace(${conversations.sourceFileId}, '^of_', '') = ${normalizePlaudFileId(id)}`
  );
}

/** O caminho canônico é o UUID. Links antigos podem referenciar uma origem externa. */
export function conversationIdentity(id: string, explicitPlaud = false) {
  if (explicitPlaud) return plaudIdentity(id);
  if (UUID.test(id)) return eq(conversations.id, id);
  return or(
    plaudIdentity(id),
    and(ne(conversations.source, 'plaud'), eq(conversations.sourceFileId, id))
  );
}
