import type { PoolClient } from 'pg';

export class GroupingConflict extends Error {}

/** A trava do publicador cobre a troca e o histórico na mesma transação. */
export async function rememberLinks(
  client: PoolClient,
  ids: string[],
  previous: Map<string, string | null>,
) {
  if (!ids.length) return null;
  const id = crypto.randomUUID();
  const result = await client.query(
    `INSERT INTO app_theme_changes (id, links)
     SELECT $1::uuid, jsonb_agg(jsonb_build_object(
       'opportunity_id', m.opportunity_id, 'previous_id', p.previous_id,
       'theme_id', m.theme_id, 'version', m.xmin::text,
       'theme_version', t.xmin::text, 'previous_version', old.xmin::text
     ))
       FROM unnest($2::text[], $3::text[]) AS p(opportunity_id, previous_id)
       JOIN app_business_theme_members m ON m.opportunity_id = p.opportunity_id
       JOIN app_business_themes t ON t.id = m.theme_id
       LEFT JOIN app_business_themes old ON old.id = p.previous_id
     HAVING count(*) = cardinality($2::text[])`,
    [id, ids, ids.map(item => previous.get(item) ?? null)]
  );
  if (result.rowCount !== 1) throw new GroupingConflict();
  return id;
}

/** Reverte só vínculos gerados nesta troca, nunca decisões ou notas do operador. */
export async function undoLinks(client: PoolClient, id: string) {
  const check = await client.query<{ total: number; intact: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE m.theme_id = l.theme_id AND m.xmin::text = l.version
              AND t.xmin::text = l.theme_version
              AND (l.previous_id IS NULL OR p.xmin::text = l.previous_version))::int AS intact
       FROM app_theme_changes h
       CROSS JOIN LATERAL jsonb_to_recordset(h.links) AS l(
          opportunity_id text, previous_id text, theme_id text, version text, theme_version text, previous_version text)
       LEFT JOIN app_business_theme_members m ON m.opportunity_id = l.opportunity_id
       LEFT JOIN app_business_themes t ON t.id = m.theme_id
       LEFT JOIN app_business_themes p ON p.id = l.previous_id
      WHERE h.id = $1 AND h.undone_at IS NULL`, [id]
  );
  const { total, intact } = check.rows[0];
  if (!total || total !== intact) throw new GroupingConflict();
  const result = await client.query<{ restored: number }>(
    `WITH links AS (
       SELECT l.* FROM app_theme_changes h
        CROSS JOIN LATERAL jsonb_to_recordset(h.links) AS l(opportunity_id text, previous_id text)
       WHERE h.id = $1 AND h.undone_at IS NULL
     ), restore AS (
       UPDATE app_business_theme_members m SET theme_id = l.previous_id, created_at = now()
         FROM links l WHERE m.opportunity_id = l.opportunity_id AND l.previous_id IS NOT NULL
         RETURNING m.opportunity_id
     ), detach AS (
       DELETE FROM app_business_theme_members m USING links l
         WHERE m.opportunity_id = l.opportunity_id AND l.previous_id IS NULL
         RETURNING m.opportunity_id
     )
     UPDATE app_theme_changes SET undone_at = now() WHERE id = $1 AND undone_at IS NULL
       RETURNING ((SELECT count(*) FROM restore) + (SELECT count(*) FROM detach))::int AS restored`,
    [id]
  );
  if (result.rows[0]?.restored !== total) throw new GroupingConflict();
}
