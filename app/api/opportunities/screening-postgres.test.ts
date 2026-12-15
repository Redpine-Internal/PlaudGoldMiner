import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';

const { database, classify, judge } = vi.hoisted(() => ({
  database: vi.fn(), classify: vi.fn(), judge: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get pool() { return database(); } }));
vi.mock('@/lib/qualification/judge', () => ({ qualify: judge }));
vi.mock('@/lib/ai/services/speaker-side', () => ({ classifySpeakerSides: classify }));

import { GET } from '@/app/api/opportunities/screening/route';

const id = (n: number) => '12345678-0000-4000-b000-' + String(n).padStart(12, '0');
const request = 'Podem nos enviar a proposta do projeto?';
const mention = 'Estamos comparando fornecedores.';
const neutral = 'Concluímos o cronograma.';

async function get(query = '', status = 200) {
  const response = await GET(new NextRequest('http://localhost/api/opportunities/screening?' + query));
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toContain('no-store');
  return response.json();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('COMMERCIAL_QUALIFICATION_ENABLED', 'true');
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  const remote = globalThis.fetch;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(remote).not.toHaveBeenCalled();
  expect(classify).not.toHaveBeenCalled();
  expect(judge).not.toHaveBeenCalled();
});

it.each([undefined, 'false', '1', 'TRUE'])('bloqueia a triagem sem consultar o banco com a flag %s', async flag => {
  vi.stubEnv('COMMERCIAL_QUALIFICATION_ENABLED', flag);
  await get('', 403);
  expect(database).not.toHaveBeenCalled();
});

it('recusa parâmetros ambíguos e cursores inválidos antes da consulta', async () => {
  const invalidDate = Buffer.from(JSON.stringify({
    date: '0000-01-01', id: id(1), includeLinked: false,
  })).toString('base64url');
  for (const query of ['includeLinked=1', 'includeLinked=false&includeLinked=true',
    'cursor=', 'cursor=inválido', 'cursor=' + invalidDate]) {
    await get(query, 400);
  }
  expect(database).not.toHaveBeenCalled();
});

describe.skipIf(!postgresAvailable)('triagem de conversas no PostgreSQL', () => {
  let cluster: Awaited<ReturnType<typeof createTestPostgres>>;
  let reader: Pool;

  beforeAll(async () => {
    cluster = await createTestPostgres();
    // Só a preparação dos dados pode escrever. A rota usa o mesmo banco em modo de leitura.
    reader = new Pool({ ...cluster.pool.options, options: '-c default_transaction_read_only=on' });
    database.mockReturnValue(reader);
  }, 30000);
  afterAll(async () => {
    await reader?.end();
    await cluster?.close();
  }, 15000);
  beforeEach(async () => {
    await cluster.pool.query('TRUNCATE meetings, app_opportunities CASCADE');
  });

  it('conta só conversas elegíveis e expõe apenas a frase literal de cada indício', async () => {
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, metadata, transcription, meeting_date)
      VALUES ($1, 'Diagnóstico', 'summarized', '{"type":"diagnostico"}', $2, '2026-05-06'),
             ($3, 'Retorno', 'summarized', '{"type":"reuniao_comercial"}', $4, NULL),
             ($5, 'Sem sinal', 'summarized', '{}', $6, NULL),
             ($7, 'Pendente', 'received', '{}', $2, NULL),
             ($8, 'Treinamento', 'summarized', '{"type":"treinamento"}', $2, NULL),
             ($9, 'Sem fala', 'summarized', '{}', E' \\t\\n ', NULL),
             ($10, 'Sem tipo', 'summarized', '{"type":"nao_classificado"}', $2, NULL)`,
    [id(1), `Speaker 1: Informação reservada.\nSpeaker 2: ${request} Outra fala privada.`,
      id(2), mention, id(3), neutral, id(4), id(5), id(6), id(7)]);
    expect(await get()).toEqual({
      scanned: 3, nextCursor: null, data: [
        { meetingId: id(1), title: 'Diagnóstico', date: '2026-05-06', linked: false, cue: 'pedido', excerpt: request },
        { meetingId: id(2), title: 'Retorno', date: null, linked: false, cue: 'mencao', excerpt: mention },
      ],
    });
  });

  it('inclui vínculos ativos só por opção, sem duplicar fontes nem reabrir descartes', async () => {
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, transcription)
      SELECT meeting, 'Conversa', 'summarized', $2 FROM unnest($1::uuid[]) AS meeting`,
    [[1, 2, 3, 4, 5, 6].map(id), request]);
    await cluster.pool.query(`INSERT INTO app_opportunities(id, conversation_id, title, pain, score, type, status)
      VALUES ('ativa', $1, 'A', 'A', 10, 'produto', 'aceita'),
             ('descartada', $2, 'B', 'B', 10, 'produto', 'descartada'),
             ('mista', $3, 'C', 'C', 10, 'produto', 'descartada')`, [id(2), id(4), id(6)]);
    await cluster.pool.query(`INSERT INTO app_opportunity_sources(id, opportunity_id, conversation_id)
      VALUES ('a', 'ativa', $1), ('b', 'descartada', $2), ('c', 'ativa', $3),
             ('d', 'ativa', 'legado'), ('e', 'descartada', $3)`, [id(3), id(5), id(6)]);
    const item = (n: number) => ({
      meetingId: id(n), title: 'Conversa', date: null, linked: n !== 1, cue: 'pedido', excerpt: request,
    });
    expect(await get()).toEqual({ scanned: 1, nextCursor: null, data: [item(1)] });
    expect(await get('includeLinked=true')).toEqual({
      scanned: 4, nextCursor: null, data: [1, 2, 3, 6].map(item),
    });
  });

  it('avança por 25 conversas mesmo sem indícios, desempata por ID e retoma entre datas nulas', async () => {
    // Ordem esperada: 2 a 27 na data recente, 1 na anterior, 28 a 51 sem data.
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, transcription, meeting_date)
      SELECT meeting, 'Teste', 'summarized', CASE WHEN n BETWEEN 2 AND 26 THEN $2 ELSE $3 END,
        CASE WHEN n = 1 THEN DATE '2026-01-01' WHEN n <= 27 THEN DATE '2026-02-01' END
      FROM unnest($1::uuid[]) WITH ORDINALITY AS t(meeting, n) ORDER BY n DESC`,
    [Array.from({ length: 51 }, (_, i) => id(i + 1)), neutral, request]);
    const first = await get();
    expect(first).toEqual({ scanned: 25, data: [], nextCursor: expect.any(String) });
    const cursor = new URLSearchParams({ cursor: first.nextCursor });
    await get(cursor + '&includeLinked=true', 400);
    const second = await get(cursor.toString());
    expect(second.scanned).toBe(25);
    expect(second.data.map((item: { meetingId: string }) => item.meetingId))
      .toEqual([27, 1, ...Array.from({ length: 23 }, (_, i) => i + 28)].map(id));
    expect(second.nextCursor).toEqual(expect.any(String));
    const last = await get(new URLSearchParams({ cursor: second.nextCursor }).toString());
    expect(last).toEqual({
      scanned: 1, nextCursor: null,
      data: [{ meetingId: id(51), title: 'Teste', date: null, linked: false, cue: 'pedido', excerpt: request }],
    });
  });
});
