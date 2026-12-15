/** Executa os handlers reais com PostgreSQL descartável e provedores simulados. */
import { spawnSync } from 'node:child_process';

const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test', LC_ALL: 'C' };
if (process.getuid?.() === 0 || ['initdb', 'pg_ctl'].some(cmd =>
  spawnSync(cmd, ['--version'], { env }).status !== 0)) {
  throw new Error('Use um usuário comum com initdb e pg_ctl no PATH.');
}
const result = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run',
  'lib/ai/mining-postgres.test.ts', 'app/api/contents/analyze/route.test.ts',
  'lib/business-themes/board-postgres.test.ts', 'lib/plaud/ingest-postgres.test.ts',
  'app/api/enrichment/editorial-postgres.test.ts',
], { env, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
