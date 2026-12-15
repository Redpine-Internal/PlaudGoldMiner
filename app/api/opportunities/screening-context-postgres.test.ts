import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';
import * as speakers from '@/lib/ai/services/speaker-side';

const { database, analyzeContext, reviewCommercialRole } = vi.hoisted(() => ({
  database: vi.fn(), analyzeContext: vi.fn(), reviewCommercialRole: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get pool() { return database(); } }));
vi.mock('@/lib/qualification/contextual', () => ({ analyzeContext }));

vi.mock('@/lib/qualification/role-review', () => ({ reviewCommercialRole }));

import { GET, POST } from '@/app/api/opportunities/screening/route';

const url = 'http://localhost/api/opportunities/screening';
const meetingId = '12345678-0000-4000-b000-000000000001';
const otherId = '12345678-0000-4000-b000-000000000002';
const transcription = 'Speaker 1: Informação reservada.\nSpeaker 2: Podemos seguir com a segunda opção?';
const result = { verdict: 'negociacao', excerpt: 'Podemos seguir com a segunda opção?', sampled: false };
const payload = { meetingId, revision: '0'.repeat(64), includeLinked: false };

async function read(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toContain('private');
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body = await response.json();
  if (status !== 200) expect(body).not.toHaveProperty('data');
  return body;
}

async function get(query = '') {
  return read(await GET(new NextRequest(url + '?' + query)), 200);
}

async function post(body: unknown, status = 200) {
  return read(await POST(new NextRequest(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })), status);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('COMMERCIAL_QUALIFICATION_ENABLED', 'true');
  vi.stubEnv('COMMERCIAL_CONTEXT_ENABLED', 'true');
  vi.stubEnv('TYPESAFE_API_KEY', 'teste-local');
  vi.stubGlobal('fetch', vi.fn());
  analyzeContext.mockResolvedValue(result);
});

afterEach(() => {
  const remote = globalThis.fetch;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(remote).not.toHaveBeenCalled();
});

const disabled = [
  ['COMMERCIAL_CONTEXT_ENABLED', undefined],
  ['COMMERCIAL_CONTEXT_ENABLED', 'false'],
  ['COMMERCIAL_CONTEXT_ENABLED', '1'],
  ['COMMERCIAL_CONTEXT_ENABLED', 'TRUE'],
  ['TYPESAFE_API_KEY', undefined],
  ['TYPESAFE_API_KEY', ''],
  ['TYPESAFE_API_KEY', '   '],
] as const;

it.each([...disabled, ['COMMERCIAL_QUALIFICATION_ENABLED', 'false'] as const])(
  'bloqueia o POST antes da consulta com %s = %s', async (key, value) => {
    vi.stubEnv(key, value);
    await post(payload, 403);
    expect(database).not.toHaveBeenCalled();
    expect(analyzeContext).not.toHaveBeenCalled();
  },
);

it('rejeita JSON inválido, campos adulterados e transcrição enviada pelo navegador', async () => {
  await read(await POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(payload) })), 400);
  for (const invalid of [
    '{', null, {}, { ...payload, meetingId: 'legado' }, { ...payload, revision: 'x'.repeat(64) },
    { ...payload, revision: '0'.repeat(63) }, { ...payload, includeLinked: 'false' },
    { ...payload, includeLinked: undefined }, { ...payload, transcription: 'Substituição' },
  ]) await post(invalid, 400);
  expect(database).not.toHaveBeenCalled();
  expect(analyzeContext).not.toHaveBeenCalled();
});

describe.skipIf(!postgresAvailable)('análise contextual de conversas no PostgreSQL', () => {
  let cluster: Awaited<ReturnType<typeof createTestPostgres>>;
  let reader: Pool;

  beforeAll(async () => {
    cluster = await createTestPostgres();
    reader = new Pool({ ...cluster.pool.options, max: 1, options: '-c default_transaction_read_only=on' });
    database.mockReturnValue(reader);
  }, 30000);
  afterAll(async () => {
    await reader?.end();
    await cluster?.close();
  }, 15000);
  beforeEach(async () => {
    await cluster.pool.query('TRUNCATE meetings, app_opportunities CASCADE');
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, transcription, meeting_date)
      VALUES ($1, 'Retorno', 'summarized', $2, '2026-05-06')`, [meetingId, transcription]);
  });

  async function current() {
    const { contextSources } = await get();
    expect(contextSources).toHaveLength(1);
    return { ...payload, revision: contextSources[0].revision };
  }

  it.each(disabled)('preserva o GET original com %s = %s', async (key, value) => {
    vi.stubEnv(key, value);
    expect(await get()).toEqual({ scanned: 1, data: [], nextCursor: null });
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it('lista todas as fontes elegíveis da página, mesmo sem indício, sem expor a transcrição', async () => {
    const request = 'Podem nos enviar a proposta do projeto?';
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, transcription)
      VALUES ($1, 'Diagnóstico', 'summarized', $2), (gen_random_uuid(), 'Pendente', 'received', $2)`,
    [otherId, request]);
    const revision = expect.stringMatching(/^[0-9a-f]{64}$/);
    const other = { meetingId: otherId, title: 'Diagnóstico', date: null, linked: false };
    expect(await get()).toEqual({
      scanned: 2, nextCursor: null, data: [{ ...other, cue: 'pedido', excerpt: request }],
      contextSources: [
        { meetingId, title: 'Retorno', date: '2026-05-06', linked: false, revision },
        { ...other, revision },
      ],
    });
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it('respeita os limites da página mesmo quando a triagem lexical não encontra indícios', async () => {
    await cluster.pool.query(`INSERT INTO meetings(status, transcription)
      SELECT 'summarized', $1 FROM generate_series(1, 25)`, [transcription]);
    const first = await get();
    expect(first.contextSources).toHaveLength(25);
    expect(first.data).toEqual([]);
    const last = await get(new URLSearchParams({ cursor: first.nextCursor }).toString());
    expect(last.contextSources).toHaveLength(1);
    expect(last.nextCursor).toBeNull();
    const ids = [...first.contextSources, ...last.contextSources].map(source => source.meetingId);
    expect(new Set(ids).size).toBe(26);
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it('aceita vínculos diretos e indiretos somente com opção explícita e preserva descartes', async () => {
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, transcription)
      VALUES ($1, 'Origem', 'summarized', 'Outra fala.')`, [otherId]);
    await cluster.pool.query(`INSERT INTO app_opportunities(id, conversation_id, title, pain, score, type)
      VALUES ('ativa', $1, 'Teste', 'Dor', 10, 'produto')`, [meetingId]);
    await cluster.pool.query(`INSERT INTO app_opportunity_sources(id, opportunity_id, conversation_id)
      VALUES ('s', 'ativa', $1)`, [otherId]);
    expect((await get()).contextSources).toEqual([]);
    const { contextSources } = await get('includeLinked=true');
    expect(contextSources).toMatchObject([{ meetingId, linked: true }, { meetingId: otherId, linked: true }]);
    for (const { meetingId, revision } of contextSources) {
      await post({ meetingId, revision, includeLinked: false }, 409);
    }
    expect(analyzeContext).not.toHaveBeenCalled();
    const linked = { meetingId, revision: contextSources[0].revision, includeLinked: true };
    expect(await post(linked)).toEqual({ data: result });
    expect(analyzeContext).toHaveBeenCalledWith(transcription, undefined, expect.objectContaining({ sides: {} }));
    await cluster.pool.query("UPDATE app_opportunities SET status='descartada'");
    expect((await get('includeLinked=true')).contextSources).toEqual([]);
    await post(linked, 409);
    await post({ meetingId: otherId, revision: contextSources[1].revision, includeLinked: true }, 409);
    expect(analyzeContext).toHaveBeenCalledTimes(1);
  });

  it('bloqueia fontes ausentes e revisões falsas antes de chamar a IA', async () => {
    const wrongId = { ...await current(), meetingId: otherId };
    await post(wrongId, 409);
    await cluster.pool.query(`INSERT INTO meetings(id, title, status, transcription, meeting_date)
      SELECT $1, title, status, transcription, meeting_date FROM meetings`, [otherId]);
    await post(wrongId, 409);
    await post(payload, 409);
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it.each(['informal', 'reuniao_interna'])('limita %s à triagem local', async type => {
    const body = await current();
    await cluster.pool.query("UPDATE meetings SET metadata=jsonb_build_object('type',$1::text)", [type]);
    expect(await get()).toMatchObject({ scanned: 1, contextSources: [] });
    await post(body, 409);
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it('confia apenas em lados da revisão da transcrição e da régua atuais', async () => {
    const sides = { v: 1, sides: [{ label: 'speaker 02', side: 'consultoria', confidence: 0.9 }] };
    await cluster.pool.query(`UPDATE meetings SET metadata=jsonb_build_object(
      'speaker_sides_revision', md5(transcription), 'speaker_sides', $1::jsonb)`, [JSON.stringify(sides)]);
    await post(await current());
    expect(analyzeContext.mock.calls.at(-1)?.[2].sides).toEqual({ 'Speaker 2': 'consultoria' });
    await cluster.pool.query(`UPDATE meetings SET transcription=transcription||' Outra frase.'`);
    await post(await current());
    expect(analyzeContext.mock.calls.at(-1)?.[2].sides).toEqual({});
    await cluster.pool.query(`UPDATE meetings SET metadata=jsonb_build_object(
      'speaker_sides_revision', md5(transcription), 'speaker_sides', $1::jsonb)`, [JSON.stringify({ ...sides, v: 0 })]);
    await post(await current());
    expect(analyzeContext.mock.calls.at(-1)?.[2].sides).toEqual({});
  });

  it('não chama o serviço de papéis sem pista, nem aceita autoria indicada pelo navegador', async () => {
    const pick = { ...await current(), mode: 'papeis' };
    await post(pick, 409);
    await post({ ...pick, sides: { 'Speaker 1': 'cliente' } }, 400);
    await post({ ...pick, partialAuthor: 'cliente' }, 400);
    await post({ ...pick, mode: 'desconhecido' }, 400);
    expect(reviewCommercialRole).not.toHaveBeenCalled();
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it('entrega a hipótese separada sem alterar a pista, o contexto ou o registro de falantes', async () => {
    const neutral = 'Precisamos verificar quais documentos estão disponíveis para o próximo encontro. '.repeat(2);
    const text = 'Speaker 1: ' + neutral + '\nSpeaker 2: ' + neutral + 'Podem enviar uma proposta?';
    await cluster.pool.query('UPDATE meetings SET transcription=$1', [text]);
    const before = await get();
    const real = await vi.importActual<typeof import('@/lib/qualification/role-review')>('@/lib/qualification/role-review');
    reviewCommercialRole.mockImplementationOnce(real.reviewCommercialRole);
    const classify = vi.spyOn(speakers, 'classifySpeakerSides').mockResolvedValueOnce({
      success: true, sides: [
        { label: 'Speaker 1', score: 1, confidence: 0.92, side: 'indeterminado' },
        { label: 'Speaker 2', score: 0.17, confidence: 0.77, side: 'cliente' },
      ],
    });
    try {
      const pick = await current();
      const body = await post({ ...pick, mode: 'papeis' });
      expect(body.data).toEqual({
        consulted: true, partialAuthor: 'cliente', missing: 'outro_lado',
        role: { author: 'indeterminado', basis: 'ausente' },
      });
      expect(classify).toHaveBeenCalledTimes(1);
      expect(analyzeContext).not.toHaveBeenCalled();
      expect(await get()).toEqual(before);
      await post(pick);
      expect(analyzeContext.mock.calls.at(-1)?.[2].sides).toEqual({});
    } finally {
      classify.mockRestore();
    }
  });

  it('separa a autoria do julgamento contextual e não reutiliza resultados após edição', async () => {
    const text = 'Speaker 3: Podem enviar uma proposta?';
    await cluster.pool.query('UPDATE meetings SET transcription=$1', [text]);
    const pick = { ...await current(), mode: 'papeis' };
    const role = { role: { author: 'cliente', basis: 'classificador' }, consulted: true };
    reviewCommercialRole.mockResolvedValueOnce(role);
    expect(await post(pick)).toEqual({ data: role });
    expect(reviewCommercialRole).toHaveBeenCalledExactlyOnceWith(text, {}, expect.any(AbortSignal));
    expect(analyzeContext).not.toHaveBeenCalled();
    reviewCommercialRole.mockImplementationOnce(async () => {
      await cluster.pool.query("UPDATE meetings SET transcription='Editada.'");
      return role;
    });
    await post(pick, 409);
    await post(pick, 409);
    expect(reviewCommercialRole).toHaveBeenCalledTimes(2);
  });

  it('expõe a atribuição local somente para a revisão correta sem revelar outros turnos', async () => {
    const text = 'Speaker 1: informação privada.\nSpeaker 2: Mandem uma proposta, por favor.';
    await cluster.pool.query(`UPDATE meetings SET transcription=$1,
      metadata=jsonb_build_object('speaker_sides_revision',md5($1),
      'speaker_sides','{"v":1,"sides":[{"label":"Speaker 02","side":"consultoria","confidence":0.8}]}'::jsonb)`, [text]);
    const body = await get();
    expect(body.data[0]).toMatchObject({ cue: 'pedido', role: { author: 'consultoria', basis: 'registro', warning: 'compra' } });
    expect(JSON.stringify(body)).not.toMatch(/informação privada|Speaker 02|confidence/);
    await cluster.pool.query("UPDATE meetings SET transcription=transcription||' Obrigado.'");
    expect((await get()).data[0]).not.toHaveProperty('role');
    expect(reviewCommercialRole).not.toHaveBeenCalled();
  });

  it('avisa o serviço quando a última aba abandona a consulta', async () => {
    const controller = new AbortController();
    const selection = await current();
    analyzeContext.mockImplementationOnce(async (_text, _query, { signal }) => {
      controller.abort();
      expect(signal.aborted).toBe(true);
      return result;
    });
    const abandoned = await POST(new NextRequest(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(selection), signal: controller.signal,
    }));
    await read(abandoned, 502);
    expect(analyzeContext.mock.calls[0][2].signal.aborted).toBe(true);
    await post(selection);
    expect(analyzeContext).toHaveBeenCalledTimes(2);
  });

  const changes = [
    ['edição', "UPDATE meetings SET transcription='Texto corrigido.'"],
    ['mudança de título', "UPDATE meetings SET title='Outro título'"],
    ['mudança de data', 'UPDATE meetings SET meeting_date=NULL'],
    ['fala vazia', "UPDATE meetings SET transcription=E' \\t\\n'"],
    ['processamento pendente', "UPDATE meetings SET status='received'"],
    ['outro tipo elegível', `UPDATE meetings SET metadata='{"type":"diagnostico"}'`],
    ['mudança de lados verificados', `UPDATE meetings SET metadata=jsonb_build_object(
      'speaker_sides_revision', md5(transcription), 'speaker_sides', '{"v":1,"sides":[]}'::jsonb)`],
    ['tipo inelegível', `UPDATE meetings SET metadata='{"type":"treinamento"}'`],
    ['vínculo ativo', `INSERT INTO app_opportunities(id, conversation_id, title, pain, score, type)
      SELECT 'ativa', id, 'Teste', 'Dor', 10, 'produto' FROM meetings`],
    ['descarte', `INSERT INTO app_opportunities(id, conversation_id, title, pain, score, type, status)
      SELECT 'removida', id, 'Teste', 'Dor', 10, 'produto', 'descartada' FROM meetings`],
  ];

  it.each(changes)('não envia a fonte à IA após %s', async (_change, sql) => {
    const body = await current();
    await cluster.pool.query(sql);
    await post(body, 409);
    expect(analyzeContext).not.toHaveBeenCalled();
  });

  it.each(changes)('omite o resultado se houver %s durante a análise', async (_change, sql) => {
    const body = await current();
    analyzeContext.mockImplementationOnce(async () => {
      await cluster.pool.query(sql);
      return result;
    });
    const conflict = await post(body, 409);
    expect(JSON.stringify(conflict)).not.toContain(result.excerpt);
    expect(analyzeContext).toHaveBeenCalledExactlyOnceWith(transcription, undefined, expect.objectContaining({ sides: {} }));
  });

  it('agrupa chamadas idênticas em andamento e retorna somente o resultado da análise', async () => {
    const body = await current();
    analyzeContext.mockImplementation(async () => {
      // Com uma única conexão, esta consulta aguarda a leitura já enfileirada pelo segundo POST.
      await reader.query('SELECT 1');
      return result;
    });
    expect(await Promise.all([post(body), post(body)])).toEqual([{ data: result }, { data: result }]);
    expect(analyzeContext).toHaveBeenCalledExactlyOnceWith(transcription, undefined, expect.objectContaining({ sides: {} }));
  });

  it('oculta detalhes da falha da IA e permite nova tentativa', async () => {
    const body = await current();
    analyzeContext.mockRejectedValueOnce(new Error('falha privada: ' + transcription));
    const failed = await post(body, 502);
    expect(JSON.stringify(failed)).not.toMatch(/privada|reservada/);
    expect(await post(body)).toEqual({ data: result });
    expect(analyzeContext).toHaveBeenCalledTimes(2);
  });
});
