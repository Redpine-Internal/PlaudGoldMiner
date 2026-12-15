import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';
import { NextRequest } from 'next/server';
import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest';

let pg: Awaited<ReturnType<typeof createTestPostgres>>;
vi.mock('@/lib/db', () => ({ pool: pg.pool }));
const { group, scan, assign } = vi.hoisted(() => ({ group: vi.fn(), scan: vi.fn(), assign: vi.fn() }));
vi.mock('@/lib/ai/services/business-theme-grouper', () => ({ groupBusinessThemes: group }));
vi.mock('@/lib/ai/services/incremental-theme-assign', () => ({ assignOrphansToThemes: assign, MAX_ORPHANS_PER_RUN: 40 }));
vi.mock('@/lib/ai/services/market-scan', () => ({ scanMarket: scan, describeMarket: () => 'Amostra' }));
vi.mock('@/lib/presentation/conversation-enrichment', () => ({ enrichWithConversation: (items: unknown[]) => items }));

const context = { params: Promise.resolve({ id: 'a' }) };
const post = (body: object) => new NextRequest('http://localhost/', { method: 'POST', body: JSON.stringify(body) });
const get = (params = '') => new NextRequest('http://localhost/?' + params);
const firstMeeting = '00000000-0000-4000-8000-000000000001';
const secondMeeting = '00000000-0000-4000-8000-000000000002';

describe.skipIf(!postgresAvailable)('painel, acervo e temas no mesmo PostgreSQL efêmero', () => {
  let themes: typeof import('@/app/api/opportunities/themes/route');
  let status: typeof import('@/app/api/opportunities/themes/[id]/route');
  let market: typeof import('@/app/api/opportunities/themes/[id]/market/route');
  let dashboard: typeof import('@/app/api/dashboard/route');
  let opportunities: typeof import('@/app/api/opportunities/route');
  const panel = async () => (await (await dashboard.GET()).json()).data;
  const board = async (params = '') => (await themes.GET(get(params))).json();
  const full = async () => (await themes.POST(post({ mode: 'full' }))).json();
  const undo = (changeId: string) => themes.POST(post({ mode: 'undo', changeId }));

  beforeAll(async () => {
    pg = await createTestPostgres();
    themes = await import('@/app/api/opportunities/themes/route');
    status = await import('@/app/api/opportunities/themes/[id]/route');
    market = await import('@/app/api/opportunities/themes/[id]/market/route');
    dashboard = await import('@/app/api/dashboard/route');
    opportunities = await import('@/app/api/opportunities/route');
  }, 30000);
  afterAll(async () => { await pg?.close(); }, 15000);

  beforeEach(async () => {
    vi.clearAllMocks();
    await pg.pool.query(`
      TRUNCATE app_business_themes, app_opportunities, meetings, app_theme_changes CASCADE;
      INSERT INTO meetings(id,title,transcription,meeting_date,source,status,metadata) VALUES
        ('${firstMeeting}','Arquivo','Discussão A',current_date,'upload','summarized','{"source_file_id":"upload-file"}'),
        ('${secondMeeting}','Reunião','Discussão B',current_date - 1,'plaud','summarized','{}');
      INSERT INTO app_business_themes(id,name,status,slug)
        VALUES ('a','Prioridade','priorizado','prioridade'),('b','Frequente','ativo','frequente');
      INSERT INTO app_opportunities(id,title,pain,score,type)
        VALUES ('a1','Título 1','Dor',10,'produto'),('a2','Título 2','Dor',90,'sistema'),
        ('b1','Título 3','Dor',80,'sistema'),('b2','Título 4','Dor',80,'produto');
      INSERT INTO app_business_theme_members(opportunity_id,theme_id) SELECT id,left(id,1) FROM app_opportunities;
      INSERT INTO app_opportunity_sources(id,opportunity_id,conversation_id)
        SELECT id,id,CASE right(id,1) WHEN '1' THEN '${firstMeeting}' ELSE '${secondMeeting}' END FROM app_opportunities;
    `);
    group.mockImplementation(async (items: { id: string }[]) => ({
      success: true, data: [{ name: 'Novo', rationale: 'Proposta', opportunityIds: items.map(i => i.id) }],
    }));
  });

  it('coloca a prioridade antes do peso e pagina só depois da ordem global', async () => {
    const data = await panel();
    expect(data.recentConversations[0].id).toBe(firstMeeting);
    expect(data.themes[0].name).toBe('Prioridade');
    expect((await board()).data[0]).toMatchObject({ id: 'a', conversationCount: 2 });
    for (const [offset, expected] of ['a2', 'a1', 'b1', 'b2'].entries()) {
      const result = await opportunities.GET(get(`view=tema&limit=1&offset=${offset}`));
      expect((await result.json()).data[0].id).toBe(expected);
    }
    const filtered = await board('type=produto&limit=1&offset=1');
    expect(filtered.data[0]).toMatchObject({ id: 'a', opportunityIds: ['a1'], conversationCount: 1 });
    expect(filtered.data[1]).toMatchObject({ id: 'b', opportunityIds: ['b2'], conversationCount: 1 });
    expect((await board('search=TITULO%202')).data).toHaveLength(1);
  });

  it('distingue restauração, arquivo e falta de vínculo, sem reabrir um tema automaticamente', async () => {
    expect((await status.PATCH(post({ status: 'arquivado', notes: 'Escolha' }), context)).status).toBe(200);
    const data = await panel();
    expect(data.themeCoverage).toMatchObject({ total: 4, mapped: 2, archived: 2, ungrouped: 0 });
    expect(data.themes).toHaveLength(1);
    expect((await board()).archived[0]).toEqual({ id: 'a', name: 'Prioridade', memberCount: 2 });
    await full();
    expect(group.mock.calls[0][0].map((o: { id: string }) => o.id)).toEqual(['b1', 'b2']);
    expect((await board()).archived[0].memberCount).toEqual(2);
    await status.PATCH(post({ status: 'ativo' }), context);
    expect((await panel()).themeCoverage).toMatchObject({ mapped: 4, archived: 0 });
    expect((await board()).data.find((t: { id: string }) => t.id === 'a').notes).toBe('Escolha');
  });

  it('mantém o cálculo de cobertura com descarte, reclassificação e fonte direta sem vínculo', async () => {
    await pg.pool.query(`
      UPDATE meetings SET metadata='{"type":"treinamento"}' WHERE id='${secondMeeting}';
      UPDATE app_opportunities SET status='descartada' WHERE id='b1';
      INSERT INTO app_opportunities(id,title,pain,score,type,conversation_id)
        VALUES ('direta','Direta','Dor',90,'produto','${firstMeeting}');
    `);
    expect((await panel()).coverage).toEqual({ total: 1, linked: 1, percent: 100 });
    expect((await board()).data[0]).toMatchObject({ opportunityIds: ['a1'], conversationCount: 1 });
    await pg.pool.query("UPDATE app_opportunities SET status='descartada' WHERE id='a1'");
    expect((await panel()).coverage.linked).toBe(0);
    expect((await panel()).themeCoverage).toMatchObject({ total: 1, mapped: 0, archived: 0, ungrouped: 1 });
  });

  it('reverte uma troca inteira sem arquivar o tema esvaziado nem mudar decisões', async () => {
    const result = await full();
    expect(result.changeId).toBeTruthy();
    expect(result.archived).toEqual([]);
    expect(result.data[0].id).toBe('a');
    expect((await undo(result.changeId)).status).toBe(200);
    expect((await board()).data[1]).toMatchObject({ id: 'b', opportunityIds: ['b1', 'b2'] });
    expect((await undo(result.changeId)).status).toBe(409);
  });

  it('recusa desfazer uma troca se a decisão mudou', async () => {
    const result = await full();
    await pg.pool.query("UPDATE app_business_themes SET notes='Escolha' WHERE id='b'");
    expect((await undo(result.changeId)).status).toBe(409);
    expect((await board()).data[1].name).toBe('Novo');
  });

  it('desfaz um encaixe incremental devolvendo a origem à fila', async () => {
    await pg.pool.query("DELETE FROM app_business_theme_members WHERE opportunity_id='b1'");
    assign.mockResolvedValue({ assigned: [{ opportunityId: 'b1', themeId: 'a' }], needsOperator: [], needsNewTheme: [] });
    const result = await (await themes.POST(post({ mode: 'incremental' }))).json();
    expect(result.ungrouped).toBe(0);
    expect((await undo(result.changeId)).status).toBe(200);
    expect((await board()).ungrouped).toBe(1);
  });

  it('não esconde negócios em um tema arquivado mesmo se o modelo repetir seu nome', async () => {
    await status.PATCH(post({ status: 'arquivado' }), context);
    group.mockResolvedValueOnce({ success: true, data: [
      { name: 'Prioridade', rationale: 'Outro assunto', opportunityIds: ['b1', 'b2'] },
    ] });
    expect((await themes.POST(post({ mode: 'full' }))).status).toBe(409);
    expect((await board()).data[0]).toMatchObject({ id: 'b', opportunityIds: ['b1', 'b2'] });
    expect((await board()).archived[0]).toEqual({ id: 'a', name: 'Prioridade', memberCount: 2 });
  });

  it('não grava uma pesquisa externa depois de arquivamento concorrente', async () => {
    scan.mockImplementationOnce(async () => {
      await status.PATCH(post({ status: 'arquivado' }), context);
      return { success: true, scan: { saturation: 1, confidence: 0.7, sources: [] } };
    });
    expect((await market.POST(post({ term: 'gestão de terceiros', confirmed: true }), context)).status).toBe(409);
    expect((await pg.pool.query("SELECT market_query FROM app_business_themes WHERE id='a'")).rows[0].market_query).toBeNull();
  });

  it('exige consentimento e catálogo público, persiste a confiança e preserva a leitura se a busca falhar', async () => {
    const term = 'gestão de terceiros';
    for (const body of [{}, { term }, { term: 'Cliente teste', confirmed: true }, { term, confirmed: true, notes: 'interno' }]) {
      expect((await market.POST(post(body), context)).status).toBe(400);
    }
    expect(scan).not.toHaveBeenCalled();
    scan.mockResolvedValueOnce({ success: true, scan: {
      saturation: 1, confidence: 0.7, bigPlayers: 0, contentOnly: false,
      sources: [{ title: 'Fornecedor', url: 'https://exemplo.com/oferta' }],
    } });
    expect((await market.POST(post({ term, confirmed: true }), context)).status).toBe(200);
    expect(scan.mock.calls[0][0]).toBe(term);
    scan.mockResolvedValueOnce({ success: false, error: { code: 'NO_RESULTS' } });
    expect((await market.POST(post({ term, confirmed: true }), context)).status).toBe(502);
    expect((await board()).data[0]).toMatchObject({
      marketConfidence: 0.7, marketScannedAt: expect.any(String), marketQuery: expect.stringContaining(term),
      marketSources: [{ title: 'Fornecedor', url: 'https://exemplo.com/oferta' }],
    });
  });
});
