import { X509Certificate } from 'node:crypto';
import { expect, it } from 'vitest';
import { connectionOptions } from '@/lib/db/connection';

it('valida a identidade do pooler mesmo se a URL tentar enfraquecer o TLS', () => {
  const options = connectionOptions('postgres://db.test.pooler.supabase.com/db?sslmode=disable&ssl=false&application_name=test');
  expect(options.connectionString).toBe('postgres://db.test.pooler.supabase.com/db?application_name=test');
  expect(options.ssl).toMatchObject({ rejectUnauthorized: true });
  const ca = new X509Certificate((options.ssl as { ca: string }).ca);
  expect(ca.fingerprint256).toBe('80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA');
});

it('só aceita conexão sem TLS no banco local', () => {
  expect(connectionOptions('postgres://db.example.org/test').ssl).toEqual({ rejectUnauthorized: true });
  expect(connectionOptions('postgres://127.0.0.1/test').ssl).toBe(false);
});
