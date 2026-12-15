import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';

const { generate, tasks, uploadImage, removeObject, signedImage } = vi.hoisted(() => ({
  generate: vi.fn(), tasks: vi.fn(), uploadImage: vi.fn(), removeObject: vi.fn(), signedImage: vi.fn(),
}));
let cluster: Awaited<ReturnType<typeof createTestPostgres>>;
vi.mock('@/lib/db', () => ({ get pool() { return cluster.pool; } }));
vi.mock('@/lib/ai/client', () => ({ azure: () => 'test', DEFAULT_MODEL: 'test' }));
vi.mock('ai', () => ({ generateObject: generate }));
vi.mock('@/lib/ai/services/project-action-generator', () => ({ generateProjectTasks: tasks }));
vi.mock('@/lib/supabaseStorage', () => ({ uploadImage, removeObject, signedImage }));

import * as reference from '@/app/api/enrichment/reference/route';
import * as enrichment from '@/app/api/enrichment/route';
import * as content from '@/app/api/contents/[id]/route';
import { POST as generateDraft } from '@/app/api/contents/[id]/draft/route';
import { GET as list } from '@/app/api/contents/route';
import { POST as project } from '@/app/api/projects/route';
import { POST as generateTasks } from '@/app/api/projects/[id]/generate/route';
import { POST as upload } from '@/app/api/enrichment/upload/route';

const source = { sourceType: 'content', sourceId: 'artigo' };
const params = (id = source.sourceId) => ({ params: Promise.resolve({ id }) });
function request(body?: unknown, method = 'POST', query = '') {
  return new NextRequest('http://localhost/api?' + query, {
    method, body: body == null ? undefined : JSON.stringify(body),
  });
}
const patch = (body: object) => content.PATCH(request(body, 'PATCH'), params());
const read = async () => (await (await content.GET(request(null, 'GET'), params())).json()).data;
const getRefs = async () => (await (await enrichment.GET(request(null, 'GET', new URLSearchParams(source).toString()))).json()).data;
const createProject = async () => (await (await project(request({ ...source, title: 'Teste', description: 'Tema' }))).json()).data;
const refRequest = (id: string, method = 'GET') => request(null, method, 'id=' + id);
const sendImage = () => {
  const form = new FormData();
  form.append('sourceType', source.sourceType);
  form.append('sourceId', source.sourceId);
  form.append('file', new File([Buffer.from('89504e470d0a1a0a', 'hex')], 'sample.png', { type: 'image/png' }));
  return upload(new NextRequest('http://localhost/api/enrichment/upload', { method: 'POST', body: form }));
};

describe.skipIf(!postgresAvailable)('edição e projetos em PostgreSQL isolado', () => {
  beforeAll(async () => { cluster = await createTestPostgres(); }, 30000);
  afterAll(async () => { await cluster?.close(); }, 15000);
  beforeEach(async () => {
    vi.resetAllMocks();
    generate.mockResolvedValue({ object: { title: 'Novo título', body: 'Alternativa' } });
    tasks.mockResolvedValue({ success: true, data: { tasks: [{ title: 'Revisar', detail: 'Detalhes' }] } });
    signedImage.mockResolvedValue('https://storage.invalid/signed');
    await cluster.pool.query(`TRUNCATE app_contents, app_idea_enrichment, app_projects, meetings CASCADE;
      INSERT INTO app_contents(id,title,theme,platform,relevance_score,mention_count)
        VALUES ('artigo','Teste','Tema','artigo',75,9)`);
  });

  it('expõe só as chaves para marcar favoritos e preserva os detalhes na lista', async () => {
    const { GET } = await import('@/app/api/enrichment/interesting/route');
    await cluster.pool.query(`INSERT INTO app_idea_enrichment(id,source_type,source_id,interesting,notes)
      VALUES (gen_random_uuid(),'content','artigo',true,repeat('x',10000))`);
    const keys = await GET(request(null, 'GET', 'fields=keys'));
    const details = await GET(request(null, 'GET'));
    const short = await keys.text();
    const full = await details.text();
    expect(JSON.parse(short)).toEqual({ data: [source] });
    expect(JSON.parse(full).data[0].notes).toHaveLength(10000);
    expect(short.length).toBeLessThan(full.length / 100);
  });

  it('lista e detalhe contam só trechos de conversas elegíveis distintas', async () => {
    await cluster.pool.query(`INSERT INTO meetings (transcription) VALUES ('A'),('B');
      INSERT INTO app_content_sources (id,content_id,conversation_id,excerpt)
        SELECT gen_random_uuid()::text,'artigo',id, CASE WHEN transcription='A' THEN 'trecho' ELSE ' ' END
          FROM meetings CROSS JOIN generate_series(1,2)`);
    expect(await read()).toMatchObject({ mentionCount: 1, version: 0 });
    const response = await list(request(null, 'GET'));
    expect((await response.json()).data[0]).toMatchObject({ mentionCount: 1, version: 0 });
  });

  it('duas abas só conseguem salvar uma edição da mesma versão, inclusive texto vazio', async () => {
    expect((await patch({ draft: 'sem revisão' })).status).toBe(428);
    const results = await Promise.all(['A', 'B'].map(draft => patch({ draft, expectedVersion: 0 })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await patch({ draft: '', expectedVersion: 1 })).status).toBe(200);
    expect(await read()).toMatchObject({ draft: '', version: 2 });
    expect((await patch({ status: 'aprovado', expectedVersion: 2 })).status).toBe(409);
  });

  it('uma resposta tardia não desfaz a publicação, e o próximo rascunho preserva o original', async () => {
    const regenerate = (expectedVersion: number) => generateDraft(request({ expectedVersion }), params());
    expect((await regenerate(0)).status).toBe(200);
    const initial = (await read()).draft;
    generate.mockImplementationOnce(async () => {
      expect((await patch({ status: 'aprovado', expectedVersion: 1 })).status).toBe(200);
      expect((await patch({ status: 'publicado', expectedVersion: 2 })).status).toBe(200);
      return { object: { title: 'Tarde', body: 'Não gravar' } };
    });
    expect((await regenerate(1)).status).toBe(409);
    expect(await read()).toMatchObject({ draft: initial, status: 'publicado', version: 3 });
    expect(await (await regenerate(3)).json()).toMatchObject({ data: { preview: true } });
    expect((await patch({ draft: 'Novo', expectedVersion: 3 })).status).toBe(409);
    expect((await patch({ draft: 'Novo', expectedVersion: 3, newDraft: true })).status).toBe(200);
    expect(await read()).toMatchObject({ draft: 'Novo', approvedDraft: initial, status: 'rascunho', version: 4 });
  });

  it('mantém a cópia antiga em separado e bloqueia notas concorrentes', async () => {
    await cluster.pool.query(`INSERT INTO app_idea_enrichment (id,source_type,source_id,text_override)
        VALUES(gen_random_uuid(),'content','artigo','legado')`);
    const put = (body: object) => enrichment.PUT(request({ ...source, ...body }, 'PUT'));
    expect((await put({ textOverride: 'outro', expectedVersion: 0 })).status).toBe(409);
    expect((await put({ notes: 'A', expectedVersion: 0 })).status).toBe(200);
    expect((await put({ notes: 'B', expectedVersion: 0 })).status).toBe(409);
    expect(await getRefs()).toMatchObject({ notes: 'A', textOverride: 'legado', version: 1 });
  });

  it('uma origem abre um único quadro até quando arquivado, projetos livres permanecem independentes', async () => {
    const [a, b] = await Promise.all([createProject(), createProject()]);
    expect(a.id).toBe(b.id);
    expect((await cluster.pool.query('SELECT id FROM app_project_columns')).rowCount).toBe(4);
    await cluster.pool.query("UPDATE app_projects SET status='arquivado',description='preservar'");
    expect(await createProject()).toMatchObject({ id: a.id, status: 'arquivado', description: 'preservar' });
    for (let i = 0; i < 2; i++) expect((await project(request({ title: 'Livre' }))).status).toBe(201);
    expect((await cluster.pool.query('SELECT id FROM app_projects')).rowCount).toBe(3);
  });

  it('gerações simultâneas criam um conjunto de tarefas e a repetição usa o recibo', async () => {
    const { id } = await createProject();
    const run = () => generateTasks(request({ action: 'plano' }), params(id));
    const results = await Promise.all([run(), run()]);
    expect(results.map(r => r.status).sort()).toEqual([200, 201]);
    tasks.mockClear();
    expect((await run()).status).toBe(200);
    expect(tasks).not.toHaveBeenCalled();
    expect((await cluster.pool.query('SELECT id FROM app_project_tasks')).rowCount).toBe(1);
  });

  it('não publica tarefas se o contexto mudar durante a geração', async () => {
    const { id } = await createProject();
    tasks.mockImplementationOnce(async () => {
      await cluster.pool.query("UPDATE app_projects SET title='Alterado'");
      return { success: true, data: { tasks: [{ title: 'Antigo', detail: 'Detalhes' }] } };
    });
    expect((await generateTasks(request({ action: 'plano' }), params(id))).status).toBe(409);
    expect((await cluster.pool.query('SELECT id FROM app_project_tasks')).rowCount).toBe(0);
  });

  it('rejeita caminhos arbitrários e links com esquemas inseguros', async () => {
    for (const input of [
      { kind: 'image', url: 'https://example.com', storagePath: '../arquivo' },
      { kind: 'link', url: 'javascript:alert(1)' },
    ]) expect((await reference.POST(request({ ...source, ...input }))).status).toBe(400);
    expect((await reference.POST(request({ ...source, kind: 'link', url: 'https://example.com' }))).status).toBe(201);
    expect((await getRefs()).references).toHaveLength(1);
  });

  it('revalida a origem antes de cada leitura, inclusive após reclassificação', async () => {
    const result = await sendImage();
    expect(result.status).toBe(201);
    const { data } = await result.json();
    expect(data.url).toBe('/api/enrichment/reference?id=' + data.id);
    expect((await reference.GET(refRequest(data.id))).status).toBe(307);
    await cluster.pool.query(`INSERT INTO meetings(transcription,metadata) VALUES ('A','{"type":"treinamento"}');
      INSERT INTO app_content_sources (id,content_id,conversation_id,excerpt) SELECT 'r','artigo',id,'trecho' FROM meetings`);
    expect((await reference.GET(refRequest(data.id))).status).toBe(404);
    expect(signedImage).toHaveBeenCalledTimes(1);
  });

  it('permite recuperar envio interrompido e repetir limpeza sem perder o vínculo', async () => {
    uploadImage.mockRejectedValueOnce(new Error('interrupção após upload'));
    expect((await sendImage()).status).toBe(502);
    const [{ id, state }] = (await getRefs()).references;
    expect(state).toBe('pending');
    expect((await reference.GET(refRequest(id))).status).toBe(404);
    expect((await reference.PATCH(refRequest(id, 'PATCH'))).status).toBe(200);
    removeObject.mockRejectedValueOnce(new Error('indisponível'));
    expect((await reference.DELETE(refRequest(id, 'DELETE'))).status).toBe(502);
    expect((await getRefs()).references[0].state).toBe('removing');
    expect((await reference.GET(refRequest(id))).status).toBe(404);
    expect((await reference.DELETE(refRequest(id, 'DELETE'))).status).toBe(200);
    expect((await getRefs()).references).toHaveLength(0);
  });
});
