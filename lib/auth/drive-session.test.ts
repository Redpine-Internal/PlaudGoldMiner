import { expect, it } from 'vitest';
import { driveConfigured, driveSession } from '@/lib/auth/drive-session';
const token = { ownerId: 'operator', accessToken: 'fake', expiresAt: Date.now() / 1000 + 300 };
it('a sessão pública jamais recebe o token, mesmo para o proprietário', () => {
  expect(driveSession(token, 'operator', false)).not.toHaveProperty('accessToken');
  expect(driveSession(token, 'operator', true).accessToken).toBe('fake');
});
it('bloqueia troca de usuário, expiração, erro de renovação e sessão sem vínculo', () => {
  for (const invalid of [token, { ...token, expiresAt: 1 }, { ...token, error: 'expired' }, { ...token, ownerId: undefined }]) {
    const session = driveSession(invalid, invalid === token ? 'second' : 'operator', true);
    expect(session.driveConnected).toBe(false);
    expect(session).not.toHaveProperty('accessToken');
  }
  expect(driveConfigured({ NODE_ENV: 'test' })).toBe(false);
  expect(driveConfigured({ NODE_ENV: 'test', AUTH_SECRET: 'a', GOOGLE_CLIENT_ID: 'b', GOOGLE_CLIENT_SECRET: 'c' })).toBe(true);
});
