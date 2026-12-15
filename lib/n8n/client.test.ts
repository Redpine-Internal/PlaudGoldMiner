import { afterEach, expect, it, vi } from 'vitest';
import { n8nOrigin } from '@/lib/n8n/client';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it('exige uma origem HTTPS explícita e não concatena um webhook completo', () => {
  expect(n8nOrigin(undefined, 'https://example.org/')).toBe('https://example.org');
  for (const raw of [undefined,'http://example.org','https://user@example.org','https://example.org/webhook/a','https://example.org/?query=1']) {
    expect(n8nOrigin(raw)).toBe('');
  }
  expect(n8nOrigin('https://example.org','https://another.invalid')).toBe('');
});

it('não chama destino implícito mesmo com segredo presente', async () => {
  vi.stubEnv('N8N_WEBHOOK_SECRET', 'test').stubEnv('N8N_BASE_URL','').stubEnv('N8N_WEBHOOK_URL','');
  vi.resetModules();
  const send = vi.fn();
  vi.stubGlobal('fetch',send);
  const client = await import('@/lib/n8n/client');
  expect(await client.pingN8n()).toMatchObject({ configured: false, reachable: false });
  expect(await client.callWebhook('execution-status', {})).toMatchObject({ ok: false });
  expect(send).not.toHaveBeenCalled();
});

it('usa a rota de status configurada sem seguir redirecionamentos', async () => {
  vi.stubEnv('N8N_WEBHOOK_SECRET','test').stubEnv('N8N_WEBHOOK_URL','https://test.invalid/').stubEnv('N8N_BASE_URL','');
  vi.resetModules();
  const send = vi.fn().mockResolvedValue(Response.json({}, {status: 401}));
  vi.stubGlobal('fetch',send);
  const client = await import('@/lib/n8n/client');
  expect(await client.pingWebhookAuth()).toMatchObject({ authOk: false, status: 401 });
  expect(send).toHaveBeenCalledWith('https://test.invalid/webhook/plaude-execution-status', expect.objectContaining({redirect:'error'}));
});
