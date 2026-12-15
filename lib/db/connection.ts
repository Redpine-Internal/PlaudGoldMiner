import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolConfig } from 'pg';

/** O pooler do Supabase usa uma autoridade própria. Nunca aceite sslmode da
 * URL substituindo a verificação de identidade configurada pelo servidor. */
export function connectionOptions(raw: string): PoolConfig {
  if (!raw) return {};
  const url = new URL(raw);
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('ssl')) url.searchParams.delete(key);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const supabase = /\.(?:pooler\.supabase\.com|supabase\.co)$/.test(url.hostname);
  return {
    connectionString: url.toString(),
    ssl: local ? false : {
      rejectUnauthorized: true,
      ...(supabase ? { ca: readFileSync(join(process.cwd(), 'lib/db/supabase-root.crt'), 'utf8') } : {}),
    },
  };
}
