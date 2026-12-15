import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const cwd = '.next/standalone';
assert.ok(existsSync(cwd + '/lib/db/supabase-root.crt'), 'CA ausente na imagem');
const port = 30000 + process.pid % 20000;
const child = spawn(process.execPath, ['server.js'], {
  stdio: 'inherit', cwd,
  env: { NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1',
    NEXT_PUBLIC_SUPABASE_URL: 'https://demo.invalid', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-only',
    AUTH_SECRET: 'only-in-temporary-smoke-server-not-a-production-key' },
});
try {
  const url = `http://127.0.0.1:${port}`;
  let login;
  for (let attempt = 0; attempt < 40 && !login && child.exitCode === null; attempt++) {
    await delay(250);
    login = await fetch(url + '/login', { redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch(() => null);
  }
  assert.equal(login?.status, 200);
  assert.match(await login.text(), /<form/i);
  const privateRoute = await fetch(url + '/novos-negocios', { redirect: 'manual' });
  assert.equal(privateRoute.status, 307);
  const redirect = new URL(privateRoute.headers.get('location'), url);
  assert.equal(redirect.origin, url);
  assert.equal(redirect.pathname, '/login');
} finally {
  if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
}
