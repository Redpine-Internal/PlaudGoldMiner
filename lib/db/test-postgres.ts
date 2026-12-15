import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { Pool } from 'pg';

export const postgresAvailable = process.getuid?.() !== 0 &&
  ['initdb', 'pg_ctl'].every(cmd => spawnSync(cmd, ['--version']).status === 0);

export async function createTestPostgres(options: { beforeUpgrade?: (pool: Pool) => Promise<void> } = {}) {
  if (!postgresAvailable) throw new Error('PostgreSQL local indisponível');
  const host = mkdtempSync('/tmp/pgm-test-');
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', PATH: process.env.PATH, LC_ALL: 'C' };
  const dir = host + '/db';
  const pool = new Pool({ host, port: 5432, database: 'postgres', user: 'tester', ssl: false });
  // pool.end() pode resolver antes de os clientes ociosos fecharem os sockets.
  // Parar o servidor nesse intervalo gera erros 57P01 depois dos testes.
  const disconnects: Promise<void>[] = [];
  pool.on('connect', client => {
    disconnects.push(new Promise<void>(resolve => client.once('end', resolve)));
  });
  let started = false;
  async function close() {
    await pool.end();
    await Promise.all(disconnects);
    if (started) execFileSync('pg_ctl', ['-D', dir, '-m', 'fast', '-w', 'stop'], { env });
    rmSync(host, { recursive: true, force: true });
  }
  try {
    execFileSync('initdb', ['-U', 'tester', '-D', dir, '-E', 'UTF8', '-A', 'trust', '--no-sync'], { env });
    execFileSync('pg_ctl', ['-D', dir, '-l', host + '/server.log', '-o', `-F -h '' -p 5432 -k ${host}`, '-w', 'start'], { env });
    started = true;
    await pool.query(readFileSync('scripts/qa/fixtures/base.sql', 'utf8'));
    const files = readdirSync('scripts/migrations').filter(f => f.endsWith('.sql')).sort();
    const apply = async (file: string) => pool.query(readFileSync('scripts/migrations/' + file, 'utf8'));
    for (const file of files.filter(f => f < '2026-12-15')) await apply(file);
    await options.beforeUpgrade?.(pool);
    for (const file of files.filter(f => f >= '2026-12-15')) await apply(file);
    return { pool, close };
  } catch (error) {
    await close();
    throw error;
  }
}
