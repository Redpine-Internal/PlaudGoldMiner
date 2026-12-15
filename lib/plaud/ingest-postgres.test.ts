import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';

let cluster: Awaited<ReturnType<typeof createTestPostgres>>;
const { processAi, classify } = vi.hoisted(() => ({ processAi: vi.fn(), classify: vi.fn() }));
vi.mock('@/lib/db', async () => {
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const pool = cluster.pool;
  return { pool, db: drizzle(pool) };
});
vi.mock('@/lib/plaud/tokens', () => ({
  getAccessToken: async () => 'teste', PlaudAuthError: class extends Error {},
}));
vi.mock('@/lib/ai/services/transcription-processor', () => ({ processTranscription: processAi }));
vi.mock('@/lib/ai/typesafe-client', () => ({ isTypeSafeConfigured: () => true }));
vi.mock('@/lib/ai/services/speaker-side', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ai/services/speaker-side')>(),
  classifySpeakerSides: classify,
}));

const key = 'a'.repeat(32);
const file = { id: 'of_' + key, name: '09-08 Palestra NR 35', created_at: '2026-09-08', duration: 12_000 };
const remote = vi.fn();
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (query = '') => new NextRequest('http://localhost/api/conversations/exemplo' + query);
const run = async () => (await import('@/lib/plaud/ingest-all')).runFullIngest('manual');

describe.skipIf(!postgresAvailable)('sincronização e identidade no PostgreSQL descartável', () => {
  beforeAll(async () => {
    cluster = await createTestPostgres();
    vi.stubEnv('PLAUD_INGEST_MIN_INTERVAL_MS', '0');
    vi.stubGlobal('fetch', remote);
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await cluster?.close();
  }, 15_000);

  beforeEach(async () => {
    vi.resetAllMocks();
    await cluster.pool.query('TRUNCATE meetings, app_opportunities, app_ingest_runs, app_mining_runs CASCADE');
    processAi.mockResolvedValue({ success: true, data: {
      summary: 'Análise do operador', topics: [], participants: [], problems: [], opportunities: [],
    } });
  });

  it('inclui Locutor na classificação de falantes somente para reuniões elegíveis', async () => {
    await cluster.pool.query(`INSERT INTO meetings(meeting_date,transcription,source,metadata)
      SELECT '2026-09-10', E'Locutor 1: Como estão?\\nLocutor 2: Tudo bem.', 'plaud', jsonb_build_object('type', t)
      FROM unnest(ARRAY['reuniao','nao_classificado','treinamento']) AS t`);
    const { classifyPendingSpeakerSides } = await import('@/lib/plaud/classify-pending-sides');
    classify.mockResolvedValue({ success: true, sides: [] });
    expect(await classifyPendingSpeakerSides()).toMatchObject({ classified: 1, skipped: 0, failed: 0 });
    expect(classify).toHaveBeenCalledOnce();
    expect(classify.mock.calls[0][0]).toMatchObject([{ label: 'Locutor 1' }, { label: 'Locutor 2' }]);
  });

  it('reavalia uma só vez reuniões mistas classificadas ou ignoradas pelo leitor antigo', async () => {
    await cluster.pool.query(`INSERT INTO meetings(meeting_date,transcription,source,metadata)
      SELECT '2026-09-10', tr, 'plaud', jsonb_build_object('type','reuniao') ||
        CASE WHEN m THEN jsonb_build_object('speaker_skip', '1/' || md5(tr))
        ELSE jsonb_build_object('speaker_sides_revision',md5(tr),'speaker_sides','{"v":1}'::jsonb) END
      FROM unnest(ARRAY[true,false]) AS m,
           (SELECT E'Speaker 1: Olá.\\nLocutor 2: Tudo bem.' AS tr) AS t`);
    const { classifyPendingSpeakerSides } = await import('@/lib/plaud/classify-pending-sides');
    classify.mockResolvedValue({ success: true, sides: [] });
    expect(await classifyPendingSpeakerSides()).toMatchObject({ classified: 2 });
    expect(await classifyPendingSpeakerSides()).toMatchObject({ classified: 0 });
    expect(classify).toHaveBeenCalledTimes(2);
  });

  it('distingue 503 de resumo inexistente, recupera só a falha e mantém edições', async () => {
    const other = { ...file, id: 'of_b' };
    let attempts = 0;
    let transcriptDownloads = 0;
    let otherDetails = 0;
    let version = '2026-09-08';
    remote.mockImplementation(async (url: string) => {
      if (url.endsWith('/transcricao')) {
        transcriptDownloads++;
        return new Response('Apresentação ' + version);
      }
      if (url.endsWith('/resumo')) {
        attempts++;
        return attempts === 1 ? new Response('', { status: 503 }) : new Response('Resumo do Plaud');
      }
      if (url.includes('page=')) return Response.json({
        data: [{ ...file, updated_at: version }, other], page_size: 50, page: 1,
      });
      const first = url.endsWith(file.id);
      if (!first) otherDetails++;
      return Response.json({
        ...(first ? { ...file, updated_at: version } : other),
        source_list: [{ data_type: 'transaction', data_link: 'https://teste.invalid/transcricao' }],
        note_list: first ? [{ data_type: 'auto_sum_note', data_link: 'https://teste.invalid/resumo' }] : [],
      });
    });

    const firstRun = await run();
    expect(firstRun.ingest.progress).toMatchObject({ mode: 'initial', confirmed: 2, unavailable: 1 });
    expect((await cluster.pool.query('SELECT ok FROM app_ingest_runs')).rows[0].ok).toBe(false);
    const { rows: [first] } = await cluster.pool.query(
      "SELECT * FROM meetings WHERE metadata->>'plaud_file_id'=$1", [key]);
    expect(first.metadata).toMatchObject({
      type: 'nao_classificado', plaud_suggested_type: 'treinamento',
      plaud_sync: { states: { transcript: 'available', summary: 'unavailable' } },
    });
    expect((await run()).ingest.progress).toMatchObject({ mode: 'reconciliation', recovered: 1 });
    expect((await cluster.pool.query('SELECT summary_text FROM summaries')).rows).toEqual([{ summary_text: 'Resumo do Plaud' }]);
    await run();
    expect(attempts).toBe(2);
    expect(otherDetails).toBe(1);
    expect(transcriptDownloads).toBe(2);
    await cluster.pool.query("UPDATE meetings SET title='Meu título',transcription='Edição' WHERE id=$1", [first.id]);
    await cluster.pool.query("UPDATE summaries SET summary_text='Meus pontos' WHERE meeting_id=$1", [first.id]);
    version = '2026-09-09';
    expect((await run()).ingest.progress.preserved).toBe(2);
    expect((await cluster.pool.query('SELECT title,transcription,summary FROM conversations WHERE id=$1', [first.id])).rows[0])
      .toEqual({ title: 'Meu título', transcription: 'Edição', summary: 'Meus pontos' });
    expect(processAi).not.toHaveBeenCalled();
    const { GET } = await import('@/app/api/conversations/[id]/route');
    expect((await GET(request(), params(first.id))).status).toBe(200);
    expect(remote).toHaveBeenLastCalledWith(expect.stringContaining('/' + file.id), expect.anything());
  });

  it('abre favoritos antigos pelo UUID local, propaga a análise e oculta dados após reclassificação', async () => {
    const { pool } = cluster;
    const { rows: [record] } = await pool.query(
      `INSERT INTO meetings(title,transcription,source,metadata) VALUES ('Minha gravação','Falas','plaud-mcp',
       jsonb_build_object('type','reuniao','plaud_file_id',$1::text)) RETURNING id`, [file.id]);
    await pool.query(`INSERT INTO app_opportunities(id,conversation_id,title,pain,score,type)
        VALUES ('teste',$1,'Negócio','Dor',70,'sistema')`, [record.id]);
    const { processPendingConversations } = await import('@/lib/plaud/process-pending');
    expect((await processPendingConversations()).processed).toBe(1);
    const { GET: detail } = await import('@/app/api/conversations/[id]/route');
    const { GET: businesses } = await import('@/app/api/conversations/[id]/opportunities/route');
    remote.mockRejectedValue(new Error('Sem rede'));
    for (const ref of [record.id, key, file.id]) {
      expect(await (await detail(request(), params(ref))).json()).toMatchObject({ data: {
        id: record.id, localConversationId: record.id, aiAnalysis: { summary: 'Análise do operador' },
      } });
      expect(await (await businesses(request(), params(ref))).json()).toMatchObject({ data: [{ id: 'teste' }] });
    }
    await pool.query(`UPDATE conversations SET type='treinamento' WHERE id=$1`, [record.id]);
    expect(await (await detail(request(), params(key))).json()).toMatchObject({ data: { aiAnalysis: null } });
    expect(await (await businesses(request(), params(key))).json()).toEqual({ data: [] });
    await pool.query(`UPDATE conversations SET type='diagnostico' WHERE id=$1`, [record.id]);
    expect(await (await detail(request(), params(key))).json()).toMatchObject({ data: { aiAnalysis: null } });
  });

  it('vincula a análise legada ao tipo e à transcrição anteriores ao PATCH', async () => {
    const { pool } = cluster;
    const { rows: [{ id }] } = await pool.query(
      `INSERT INTO meetings(title,transcription,source,status,metadata)
       VALUES ('Cliente','Texto original','plaud','summarized',
       '{"type":"reuniao_comercial","plaud_file_id":"abc","ai_analysis":{"version":1,"summary":"Tipo antigo",
          "topics":[],"participants":[],"problems":[],"analyzedAt":"2026-01-01"}}') RETURNING id`);
    remote.mockRejectedValue(new Error('Sem rede'));
    const { GET, PATCH } = await import('@/app/api/conversations/[id]/route');
    const change = async (body: object) => {
      const edit = new NextRequest('http://localhost/', { method: 'PATCH', body: JSON.stringify(body) });
      expect((await PATCH(edit, params(id))).status).toBe(200);
      return (await (await GET(request(), params(id))).json()).data.aiAnalysis;
    };
    expect(await change({ type: 'diagnostico' })).toBeNull();
    expect(await change({ type: 'reuniao_comercial' })).toMatchObject({ summary: 'Tipo antigo' });
    expect(await change({ transcription: 'Texto atualizado' })).toBeNull();
    expect(await change({ title: 'Novo título' })).toBeNull();
  });

  it('oculta a análise legada quando o Plaud substitui a transcrição', async () => {
    const { ingestPlaudFile } = await import('@/lib/plaud/ingest');
    const { getConversationAiAnalysisById } = await import('@/lib/ai/conversation-analysis-store');
    const sync = (transcript: string) => ingestPlaudFile(file.id, {
      getFileContent: async () => ({
        file: { ...file, start_at: file.created_at }, transcript, summary: '', topics: [],
        artifacts: { transcript: 'available', summary: 'absent', topics: 'absent' },
      }),
    });
    const { meetingId } = await sync('Original');
    await cluster.pool.query(`UPDATE meetings SET status='summarized', metadata=metadata ||
      '{"type":"diagnostico","ai_analysis":{"version":1,"summary":"Legado","topics":[],
        "participants":[],"problems":[],"analyzedAt":"2026-01-01"}}'::jsonb WHERE id=$1`, [meetingId]);
    expect((await getConversationAiAnalysisById(meetingId))?.analysis?.summary).toBe('Legado');
    await sync('Nova versão');
    expect((await getConversationAiAnalysisById(meetingId))?.analysis).toBeNull();
    await sync('Original');
    expect((await getConversationAiAnalysisById(meetingId))?.analysis?.summary).toBe('Legado');
  });

  it('reclassifica falantes legados sem revisão uma única vez por transcrição', async () => {
    const { pool } = cluster;
    await pool.query(`INSERT INTO meetings(title,transcription,source,metadata)
      VALUES ('Cliente',E'Speaker 1: Oi\nSpeaker 2: Olá','plaud',
      '{"type":"diagnostico","speaker_sides":{"v":1,"sides":[{"label":"Speaker 1","side":"cliente"}]}}');
      UPDATE meetings SET transcription=E'Speaker 1: Alteração\nSpeaker 2: Alterado'`);
    const { classifyPendingSpeakerSides } = await import('@/lib/plaud/classify-pending-sides');
    classify.mockResolvedValue({ success: true, sides: [] });
    expect((await classifyPendingSpeakerSides()).classified).toBe(1);
    expect((await classifyPendingSpeakerSides()).classified).toBe(0);
    await pool.query(`UPDATE meetings SET transcription=E'Speaker 1: Outra fala\nSpeaker 2: Resposta'`);
    expect((await classifyPendingSpeakerSides()).classified).toBe(1);
    expect(classify).toHaveBeenCalledTimes(2);
  });

  it('não une uma origem legada ao Plaud por um ID hexadecimal e resolve o vínculo externo antes e após ingestão', async () => {
    const { pool } = cluster;
    const { rows: [legacy] } = await pool.query(
      `INSERT INTO meetings(title,transcription,source,metadata) VALUES ('Arquivo','Texto','legacy',
       jsonb_build_object('source_file_id',$1::text)) RETURNING id`, [key]);
    const { GET } = await import('@/app/api/conversations/[id]/route');
    expect(await (await GET(request(), params(key))).json()).toMatchObject({ data: { source: 'legacy', id: legacy.id } });
    expect(remote).not.toHaveBeenCalled();
    remote.mockResolvedValue(Response.json(file));
    expect(await (await GET(request('?source=plaud'), params(file.id))).json()).toMatchObject({
      data: { source: 'plaud', id: file.id, localConversationId: null },
    });
    const { stagePlaudFile } = await import('@/lib/plaud/ingest');
    const local = await stagePlaudFile({ ...file, start_at: file.created_at });
    expect((await GET(request(), params(key))).status).toBe(409);
    expect(await (await GET(request('?source=plaud'), params(key))).json()).toMatchObject({
      data: { source: 'plaud', id: local.meetingId },
    });
    expect(await (await GET(request(), params(legacy.id))).json()).toMatchObject({ data: { source: 'legacy' } });
  });

  it('não cria registros se ultrapassar o limite, mesmo quando a execução se repete', async () => {
    remote.mockImplementation(async () => Response.json({
      data: Array.from({ length: 21 }, (_, i) => ({ ...file, id: 'of_' + i })),
    }));
    await expect(run()).rejects.toThrow(/21 de 21/);
    await expect(run()).rejects.toThrow(/21 de 21/);
    const { rows } = await cluster.pool.query('SELECT ok,progress FROM app_ingest_runs');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({
      ok: false, progress: { mode: 'initial', planned: 21, confirmed: 0, interrupted: 21 },
    });
    expect((await cluster.pool.query('SELECT id FROM meetings')).rows).toEqual([]);
    expect(remote).toHaveBeenCalledTimes(2);
  });

  it('retoma a revisão limitada sem redownload dos itens já conferidos', async () => {
    const files = Array.from({ length: 21 }, (_, i) => ({ ...file, id: 'of_' + i, updated_at: '2026-09-08' }));
    await cluster.pool.query(
      `INSERT INTO meetings(title,transcription,source,metadata)
       SELECT 'Legado','Falas','plaud-mcp',jsonb_build_object('plaud_file_id',i::text,'type','nao_classificado')
       FROM generate_series(0,20) i`);
    remote.mockImplementation(async (url: string) => Response.json(url.includes('page=') ? { data: files } : {
      ...files.find(f => url.endsWith('/' + f.id)), source_list: [{ data_type: 'transaction', data_content: 'Falas' }],
    }));
    expect((await run()).ingest.progress).toMatchObject({ planned: 0, deferred: 1, reviewDeferred: 1, nextFile: '9' });
    expect((await cluster.pool.query('SELECT ok FROM app_ingest_runs')).rows[0].ok).toBe(true);
    expect((await run()).ingest.progress).toMatchObject({ planned: 0, deferred: 0, nextFile: null });
    expect(remote).toHaveBeenCalledTimes(23);
    expect((await cluster.pool.query('SELECT id FROM meetings')).rowCount).toBe(21);
  });

  it('alcança o 501º após 500 textos vazios e o 26º após 25 gravações de um único falante', async () => {
    const { pool } = cluster;
    await pool.query(`INSERT INTO meetings(meeting_date,transcription,source,metadata)
      SELECT '2026-09-01', E' \t\n','upload','{"type":"reuniao"}' FROM generate_series(1,500);
      INSERT INTO meetings(meeting_date,transcription,source,metadata)
      VALUES ('2026-09-02','Conteúdo','upload','{"type":"reuniao"}');`);
    const { processPendingConversations } = await import('@/lib/plaud/process-pending');
    expect(await processPendingConversations({ deadline: 0 })).toMatchObject({ deferred: true, processed: 0 });
    expect(await processPendingConversations()).toEqual({ processed: 1, failed: 0 });
    expect(processAi).toHaveBeenCalledOnce();

    await pool.query(`INSERT INTO meetings(meeting_date,transcription,source,metadata)
      SELECT '2026-09-10','Speaker 1: Fala','plaud','{"type":"reuniao"}' FROM generate_series(1,25);
      INSERT INTO meetings(meeting_date,transcription,source,metadata)
      VALUES ('2026-09-09',E'Speaker 1: Olá\nSpeaker 2: Bom dia','plaud','{"type":"reuniao"}');`);
    const { classifyPendingSpeakerSides } = await import('@/lib/plaud/classify-pending-sides');
    classify.mockResolvedValue({ success: true, sides: [] });
    expect(await classifyPendingSpeakerSides()).toMatchObject({ skipped: 25, deferred: true });
    expect(await classifyPendingSpeakerSides()).toMatchObject({ classified: 1, skipped: 0 });
    expect(classify).toHaveBeenCalledOnce();
    await pool.query(`UPDATE meetings SET transcription=E'Speaker 1: Alô\nSpeaker 2: Oi'
       WHERE id = (SELECT id FROM meetings WHERE metadata ? 'speaker_skip' LIMIT 1)`);
    expect(await classifyPendingSpeakerSides()).toMatchObject({ classified: 1, skipped: 0 });
    expect(classify).toHaveBeenCalledTimes(2);
  });
});
