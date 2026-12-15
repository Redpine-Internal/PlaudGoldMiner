import { expect, it } from 'vitest';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';

it.skipIf(!postgresAvailable)('aguarda a desconexão de todos os clientes antes de encerrar o PostgreSQL de teste', async () => {
  const { pool, close } = await createTestPostgres();
  let disconnected = 0;
  pool.on('remove', () => { disconnected++; });
  try {
    await Promise.all(Array.from({ length: 5 }, () => pool.query('SELECT 1')));
    expect(pool.totalCount).toBe(5);
  } finally {
    await close();
  }
  expect(disconnected).toBe(5);
}, 30000);
