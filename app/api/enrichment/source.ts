import { pool } from '@/lib/db';
import {
  contentIsEligibleSql,
  opportunityHasEligibleSourceSql,
} from '@/lib/conversations/classification';

const SOURCE_TYPES = ['opportunity', 'insight', 'content'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export function isSourceType(v: unknown): v is SourceType {
  return typeof v === 'string' && (SOURCE_TYPES as readonly string[]).includes(v);
}

export async function sourceIsEligible(sourceType: SourceType, sourceId: string): Promise<boolean> {
  if (sourceType === 'insight') return true;

  const table = sourceType === 'opportunity' ? 'app_opportunities' : 'app_contents';
  const alias = sourceType === 'opportunity' ? 'o' : 'c';
  const eligibility = sourceType === 'opportunity'
    ? opportunityHasEligibleSourceSql(alias)
    : contentIsEligibleSql(alias);
  const result = await pool.query<{ eligible: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM ${table} ${alias}
        WHERE ${alias}.id::text = $1
          AND ${eligibility}
     ) AS eligible`,
    [sourceId]
  );
  return result.rows[0]?.eligible === true;
}

export async function ensureEnrichmentId(sourceType: SourceType, sourceId: string) {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO app_idea_enrichment (id, source_type, source_id) VALUES ($1, $2, $3)
     ON CONFLICT (source_type, source_id) DO UPDATE SET updated_at = now() RETURNING id`,
    [crypto.randomUUID(), sourceType, sourceId]
  );
  return result.rows[0].id;
}
