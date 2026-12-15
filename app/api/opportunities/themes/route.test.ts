import { NextRequest } from 'next/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Testes da rota de temas.
 *
 * O que importa aqui é o contrato de custo e de atomicidade: abrir a página não
 * pode gastar cota da Azure, e um agrupamento que falhe no meio não pode deixar
 * a tela com metade dos temas.
 */

interface Call {
  sql: string;
  params: unknown[];
}

const calls: Call[] = [];
const results: Array<{ rows: unknown[]; rowCount?: number }> = [];

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  calls.push({ sql, params });
  return results.shift() ?? { rows: [], rowCount: 0 };
});

const release = vi.fn();
const connect = vi.fn(async () => ({ query, release }));
vi.mock('@/lib/db', () => ({
  pool: {
    query,
    connect,
  },
}));

const groupBusinessThemes = vi.fn();
vi.mock('@/lib/ai/services/business-theme-grouper', () => ({
  groupBusinessThemes: (...args: unknown[]) => groupBusinessThemes(...args),
}));

const assignOrphansToThemes = vi.fn();
vi.mock('@/lib/ai/services/incremental-theme-assign', () => ({
  assignOrphansToThemes: (...args: unknown[]) => assignOrphansToThemes(...args),
  MAX_ORPHANS_PER_RUN: 40,
}));

const { GET: getRoute, POST: postRoute } = await import('@/app/api/opportunities/themes/route');

const GET = () => getRoute(new NextRequest('http://localhost/api/opportunities/themes'));
const POST = (body?: unknown) =>
  postRoute(new NextRequest('http://localhost/api/opportunities/themes', {
    method: 'POST', body: JSON.stringify(body),
  }));

/** Linha como o Postgres devolve, já agregada. */
const linha = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  name: 'Cultura e liderança',
  rationale: 'o que une o grupo',
  updated_at: '2026-08-31',
  opportunity_ids: ['o1', 'o2'],
  conversation_count: 9,
  conversation_titles: ['Conversa A', 'Conversa B'],
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  results.length = 0;
  query.mockClear();
  connect.mockClear();
  assignOrphansToThemes.mockReset();
  release.mockClear();
  groupBusinessThemes.mockReset();
});

describe('GET /api/opportunities/themes', () => {
  it('lê o cache sem nunca chamar a IA', async () => {
    // A cota da Azure é apertada; abrir a página não pode consumi-la.
    results.push({ rows: [linha()] }, { rows: [{ n: 0 }] });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(groupBusinessThemes).not.toHaveBeenCalled();
    expect(body.data[0].conversationCount).toBe(9);
    expect(body.data[0].opportunityIds).toEqual(['o1', 'o2']);
    expect(calls[0].sql).toContain("status IS DISTINCT FROM 'descartada'");
    expect(calls[0].sql).toContain("c.status = 'processado'");
    expect(calls[1].sql).toContain("status IS DISTINCT FROM 'descartada'");
  });

  it('informa quantos negócios ficaram fora dos temas', async () => {
    // É o gatilho de "reagrupar": sem isso o usuário teria que adivinhar.
    results.push({ rows: [linha()] }, { rows: [{ n: 3 }] });

    const body = await (await GET()).json();

    expect(body.ungrouped).toBe(3);
  });

  it('responde 500 sem vazar o erro interno', async () => {
    query.mockImplementationOnce(async () => {
      throw new Error('connection refused para postgres://user:senha@host');
    });

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('senha');
  });
});

describe('POST /api/opportunities/themes', () => {
  const candidates = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `o${i}`, title: `Negócio ${i}`, type: 'consultoria', subtype: null,
    theme_id: 'anterior', member_version: '1', theme_version: '5',
  }));
  const grouped = (opportunityIds: string[]) => ({
    success: true,
    data: [{ name: '  Gestão   DE Terceiros  ', rationale: 'x', opportunityIds }],
  });
  const themes = [{ id: 't1', name: 'Cultura', rationale: null }];
  const orphans = [{ id: 'o0', title: 'Cultura', context: null, pain: null }];
  const decision = {
    assigned: [{ opportunityId: 'o0', themeId: 't1' }],
    needsOperator: [], needsNewTheme: [], unavailable: false,
  };
  const incremental = () => POST({ mode: 'incremental' });
  const sqls = () => calls.map((c) => c.sql.trim());
  const noWrites = () => expect(sqls().some((sql) => /^(INSERT|DELETE|UPDATE|WITH janela)/.test(sql))).toBe(false);

  beforeEach(() => {
    // Respostas por consulta. Leituras repetidas simulam mudanças durante a IA.
    const initial = candidates(2);
    query.mockImplementation(async (sql, params = []) => {
      calls.push({ sql, params });
      const rows =
        sql.includes('AS member_version') ? (results.shift()?.rows ?? initial) :
        sql.includes('SELECT id, name, rationale FROM') ? themes :
        sql.includes('o.pain, o.context') ? (results.shift()?.rows ?? orphans) :
        sql.includes('INSERT INTO app_theme_changes') ? [{}] :
        sql.includes('ON CONFLICT (slug)') ? [{ id: 't1', slug: 'gestão de terceiros' }] :
        sql.includes('WITH membros') ? [linha()] :
        sql.includes('AS n') ? [{ n: 3 }] :
        [];
      const inserted = sql.startsWith('INSERT INTO app_business_theme_members');
      return { rows, rowCount: inserted ? (params[0] as string[]).length : rows.length };
    });
    groupBusinessThemes.mockResolvedValue(grouped(['o1', 'o0']));
    assignOrphansToThemes.mockResolvedValue(decision);
  });

  it.each([undefined, {}, { mode: 'full' }])('publica o conjunto completo (%j) e conta os órfãos após o commit', async (body) => {
    const res = await POST(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ungrouped: 3, message: expect.stringContaining('1 tema') });
    expect(connect).toHaveBeenCalledAfter(groupBusinessThemes);
    expect(sqls()).toContain('COMMIT');
    expect(sqls().findIndex((sql) => sql.includes('AS n'))).toBeGreaterThan(sqls().indexOf('COMMIT'));
    expect(calls[0].sql).toContain("status IS DISTINCT FROM 'descartada'");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('preserva o slug, as decisões e os vínculos fora da troca', async () => {
    await POST();
    expect(sqls().some((sql) => sql.startsWith('DELETE'))).toBe(false);
    expect(calls.find((c) => c.sql.includes('ON CONFLICT (slug)'))?.params[2]).toEqual(['gestão de terceiros']);
    const members = calls.find((c) => c.sql.includes('INSERT INTO app_business_theme_members'));
    expect(members?.sql).toContain('WHERE m.theme_id IS DISTINCT FROM EXCLUDED.theme_id');
    expect(members?.params).toEqual([['o1', 'o0'], ['t1', 't1']]);
    expect(sqls().some((s) => s.includes('first_seen_at') && s.includes('LEAST'))).toBe(true);
    expect(calls.some(c => c.sql.includes("SET status = 'arquivado'"))).toBe(false);
    expect(calls.find(c => c.sql.includes('INSERT INTO app_theme_changes'))?.params.slice(1))
      .toEqual([['o1', 'o0'], ['anterior', 'anterior']]);
  });

  it('funde slugs repetidos na gravação em lote, preservando todos os vínculos', async () => {
    groupBusinessThemes.mockResolvedValue({
      success: true,
      data: [
        { name: 'Gestão de Terceiros', rationale: 'explicação', opportunityIds: ['o1'] },
        { name: 'Gestão   de terceiros', rationale: '', opportunityIds: ['o0'] },
      ],
    });
    const res = await POST();
    expect((await res.json()).message).toContain('1 tema');
    const themes = calls.filter((c) => c.sql.includes('ON CONFLICT (slug)'));
    expect(themes).toHaveLength(1);
    expect(themes[0].params.slice(2)).toEqual([['gestão de terceiros'], ['explicação']]);
    expect(calls.find((c) => c.sql.includes('INSERT INTO app_business_theme_members'))?.params)
      .toEqual([['o1', 'o0'], ['t1', 't1']]);
  });

  it('desfaz a troca se a gravação confirmar menos vínculos que o esperado', async () => {
    const original = query.getMockImplementation()!;
    query.mockImplementation(async (sql, params) => {
      if (sql.includes('INSERT INTO app_business_theme_members')) return { rows: [], rowCount: 1 };
      return original(sql, params);
    });
    expect((await POST()).status).toBe(409);
    expect(sqls()).toContain('ROLLBACK');
    expect(sqls()).not.toContain('COMMIT');
  });

  it.each([
    { ids: [] }, { ids: ['o1'] }, { ids: ['o1', 'o1'] }, { ids: ['o1', 'x'] },
    { ids: ['o0', 'o1', 'o1'] }, { ids: ['o0', 'o1', 'x'] },
  ])('bloqueia cobertura incompleta, repetida ou alheia ($ids)', async ({ ids }) => {
    groupBusinessThemes.mockResolvedValue(grouped(ids));
    expect((await POST()).status).toBe(502);
    expect(connect).not.toHaveBeenCalled();
    noWrites();
  });

  it('mantém os 81 vínculos se a resposta trouxer só os primeiros 80', async () => {
    results.push({ rows: candidates(81) });
    groupBusinessThemes.mockResolvedValue(grouped(candidates(80).map((o) => o.id)));
    expect((await POST()).status).toBe(502);
    expect(connect).not.toHaveBeenCalled();
    noWrites();
  });

  it('não ocupa a conexão durante a IA nem grava se faltar cota', async () => {
    groupBusinessThemes.mockResolvedValue({
      success: false, error: { code: 'RATE_LIMIT', message: 'cota estourada' },
    });
    expect((await POST()).status).toBe(429);
    expect(connect).not.toHaveBeenCalled();
    noWrites();
  });

  it('recusa agrupar sem candidatos', async () => {
    results.push({ rows: [] });
    expect((await POST()).status).toBe(400);
    expect(groupBusinessThemes).not.toHaveBeenCalled();
  });

  it.each([
    { change: { title: 'Editado' } }, { change: { theme_id: 'encaixe' } },
    { change: { member_version: '2' } }, { change: { theme_version: '6' } },
  ])('rejeita mudança concorrente sob a trava ($change)', async ({ change }) => {
    const current = candidates(2);
    Object.assign(current[0], change);
    results.push({ rows: candidates(2) }, { rows: current });
    expect((await POST()).status).toBe(409);
    expect(sqls()[2]).toContain('LOCK TABLE app_business_theme_members');
    expect(sqls()[3]).toContain('member_version');
    expect(sqls()).toContain('ROLLBACK');
    expect(sqls()).not.toContain('COMMIT');
    expect(release).toHaveBeenCalled();
    noWrites();
  });

  it('faz rollback se falhar depois de alterar os vínculos', async () => {
    const original = query.getMockImplementation()!;
    query.mockImplementation(async (sql, params) => {
      if (sql.includes('WITH janela')) throw new Error('deadlock');
      return original(sql, params);
    });
    expect((await POST()).status).toBe(500);
    expect(sqls()).toContain('ROLLBACK');
    expect(sqls()).not.toContain('COMMIT');
    expect(release).toHaveBeenCalled();
  });

  it('recusa modo desconhecido sem disparar agrupamento completo', async () => {
    expect((await POST({ mode: 'incremetal' })).status).toBe(400);
    expect(groupBusinessThemes).not.toHaveBeenCalled();
    noWrites();
  });

  it('incremental sem órfãos só devolve o painel atual', async () => {
    results.push({ rows: [] });
    const res = await incremental();
    expect(res.status).toBe(200);
    expect((await res.json()).assigned).toEqual([]);
    expect(assignOrphansToThemes).not.toHaveBeenCalled();
    expect(groupBusinessThemes).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    noWrites();
  });

  it('incremental sem temas pede formação explícita', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect((await incremental()).status).toBe(409);
    expect(assignOrphansToThemes).not.toHaveBeenCalled();
    expect(groupBusinessThemes).not.toHaveBeenCalled();
    noWrites();
  });

  it.each([{ assigned: [] }, { assigned: decision.assigned }])('indisponibilidade deixa os encaixes pendentes (%j)', async ({ assigned }) => {
    assignOrphansToThemes.mockResolvedValue({ ...decision, assigned, unavailable: true });
    expect((await incremental()).status).toBe(503);
    expect(groupBusinessThemes).not.toHaveBeenCalled();
    noWrites();
  });

  it('incremental insere apenas órfãos e nunca substitui um vínculo', async () => {
    const res = await incremental();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ungrouped: 3, assigned: decision.assigned });
    expect(groupBusinessThemes).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledAfter(assignOrphansToThemes);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO app_business_theme_members'));
    expect(insert?.sql).toContain('ON CONFLICT (opportunity_id) DO NOTHING');
    expect(insert?.params).toEqual([['o0'], ['t1']]);
    expect(sqls()).toContain('COMMIT');
  });

  it('não sobrescreve um encaixe concorrente', async () => {
    results.push({ rows: orphans }, { rows: [] });
    expect((await incremental()).status).toBe(409);
    expect(sqls()).toContain('ROLLBACK');
    noWrites();
  });
});
