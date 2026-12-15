import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';

const generate = vi.hoisted(() => vi.fn());
let local: Awaited<ReturnType<typeof createTestPostgres>>;
vi.mock('@/lib/db', async () => {
  const { drizzle } = await import('drizzle-orm/node-postgres');
  return { pool: local.pool, db: drizzle(local.pool) };
});
vi.mock('@/lib/ai/services/content-suggestion-generator', () => ({ generateContentSuggestions: generate }));
const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const request = (body: object = {}) => new NextRequest('http://localhost/api', { method: 'POST', body: JSON.stringify(body) });
const suggestion = (ids: string[]) => ({
  title: 'Conteúdo', platform: 'artigo', theme: 'Rotina', relevanceScore: 0.5, mentionCount: 9,
  sourceExcerpts: ids.map(conversationId => ({conversationId, excerpt: 'Dor conhecida'})),
});

describe.skipIf(!postgresAvailable)('pautas e recortes em banco atualizado', () => {
  let route: typeof import('./route');
  let exporter: typeof import('@/app/api/export/route');
  beforeAll(async () => {
    local = await createTestPostgres({ beforeUpgrade: async pool => {
      await pool.query(`INSERT INTO app_contents(id,title,theme,platform,relevance_score,draft)
        VALUES('old','Pauta','Rotina','artigo',1,'Texto humano')`);
    } });
    route = await import('./route');
    exporter = await import('@/app/api/export/route');
    await local.pool.query(`
      INSERT INTO meetings(id,title,transcription,meeting_date,status)
        VALUES ('${id}','A','Dados','2025-01-01','summarized'),('${other}','B','Dados','2025-01-02','summarized');
      INSERT INTO app_opportunities(id,conversation_id,title,pain,type,score,created_at)
        VALUES('n','${id}','A','Dor','sistema',75,'2025-03-01');
      INSERT INTO app_opportunity_sources(id,opportunity_id,conversation_id)
        VALUES('s','n','${other}');`);
  }, 30000);
  afterAll(async () => { await local?.close(); });

  it('atualiza a base sem inventar a escala do legado nem substituir rascunhos', async () => {
    expect((await local.pool.query("SELECT * FROM app_contents WHERE id='old'")).rows[0])
      .toMatchObject({ draft: 'Texto humano', relevance_scale: null, editorial_version: 0 });
  });
  it('considera fonte secundária, deduplica e recusa pauta sem origem', async () => {
    generate.mockResolvedValue({ success: true, data: { suggestions: [
      suggestion(['inválida']), suggestion([id,id,'desconhecida',other]),
    ] } });
    const res = await route.POST(request());
    expect(await res.json()).toMatchObject({
      data: [{ mentionCount: 2, relevanceScale: 100, relevanceScore: 0.5 }],
      summary: { suggestions: 1, rejected: 1 },
    });
    expect(generate.mock.calls[0][0].find((c: {id:string}) => c.id === other).opportunities).toHaveLength(1);
    expect((await local.pool.query('SELECT * FROM app_content_sources')).rowCount).toBe(2);
  });
  it('abre exatamente as filas de processamento e transcrição do painel', async () => {
    await local.pool.query(`INSERT INTO meetings(title, transcription, metadata, source) VALUES
      ('Pronta','Olá','{"type":"reuniao"}','plaud'),
      ('Aguardando', E'\\t\\n','{}','plaud'),
      ('Sem texto','','{}','upload'),
      ('Fora','Olá','{"type":"nao_classificado"}','plaud')`);
    const { GET } = await import('@/app/api/conversations/route');
    for (const [fila, title] of [['processar','Pronta'], ['transcricao','Aguardando']]) {
      const result = await GET(new NextRequest('http://localhost/api/conversations?fila=' + fila));
      expect(await result.json()).toMatchObject({ total: 1, data: [{ title }] });
    }
  });
  it('devolve a ideia já calculada com origem elegível', async () => {
    await local.pool.query("UPDATE app_opportunities SET generated_idea='Proposta' WHERE id='n'");
    const idea = await import('@/app/api/opportunities/idea/route');
    const response = await idea.POST(request({ id: 'n' }));
    expect(await response.json()).toEqual({ data: { idea: 'Proposta', cached: true } });
  });
  it('desfaz a pauta e as fontes se a última escrita falhar', async () => {
    const before = await local.pool.query('SELECT id FROM app_contents ORDER BY id');
    await local.pool.query(`ALTER TABLE app_content_sources ADD CONSTRAINT falha CHECK (conversation_id<>'${other}') NOT VALID`);
    generate.mockResolvedValue({ success: true, data: { suggestions: [suggestion([id]),suggestion([other])] } });
    expect((await route.POST(request())).status).toBe(500);
    expect((await local.pool.query('SELECT id FROM app_contents ORDER BY id')).rows).toEqual(before.rows);
  });
  it('filtro por data da conversa considera a origem secundária e coincide com a prévia', async () => {
    const dates = { startDate:'2025-01-02',endDate:'2025-01-02',dateBasis:'conversation' };
    const preview = await exporter.GET(new NextRequest('http://localhost/api?' + new URLSearchParams(dates)));
    const body = { ...dates, includeConversations:true, includeOpportunities:true, includeContents:true };
    const result = await (await exporter.POST(request(body))).json();
    expect(result.counts).toEqual((await preview.json()).counts);
    expect(result.counts.opportunities).toBe(1);
    const legacy = await (await exporter.POST(request({includeContents:true,dateBasis:'artifact'}))).json();
    expect(legacy.contents.find((row: {id:string}) => row.id === 'old').mentionCount).toBe(0);
    const { PATCH } = await import('@/app/api/contents/[id]/route');
    await local.pool.query("UPDATE app_contents SET draft=E'\\t\\n',status='em_revisao' WHERE id='old'");
    const approval = await PATCH(request({ status: 'aprovado', expectedVersion: 0 }), { params: Promise.resolve({ id: 'old' }) });
    expect(approval.status).toBe(409);
    const created = await (await exporter.POST(request({ ...body,dateBasis:'artifact' }))).json();
    expect(created.counts.opportunities).toBe(0);
  });
});
