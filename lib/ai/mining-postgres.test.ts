import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptionResult } from '@/lib/ai/prompts/process-transcription';

// Nunca usa a conexão da aplicação. O cluster de testes só escuta em socket
// Unix no diretório privado do processo e não herda opções PG* do ambiente.
const { batch, processAi, remote } = vi.hoisted(() => ({
  batch: vi.fn(), processAi: vi.fn(), remote: vi.fn(),
}));
let local: Awaited<ReturnType<typeof createTestPostgres>>;
vi.mock('@/lib/db', async () => {
  const { drizzle } = await import('drizzle-orm/node-postgres');
  return { pool: local.pool, db: drizzle(local.pool) };
});
vi.mock('@/lib/ai/services/opportunity-batch-analyzer', () => ({ analyzeOpportunityBatch: batch }));
vi.mock('@/lib/ai/services/transcription-processor', () => ({ processTranscription: processAi }));
vi.mock('@/lib/plaud/client', () => ({ getFileContent: remote }));

const id = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';
const fileId = 'a'.repeat(32);
const text = 'A equipe precisa de outra ferramenta.';
const item = { title: 'Ferramenta', type: 'sistema', subtype: '', score: 90, pain: 'Retrabalho', context: 'Projeto', excerpt: text } as const;
const ai: TranscriptionResult = {
  opportunities: [item], suggestedTitle: 'Outro', suggestedType: 'treinamento',
  summary: 'Análise', topics: [], participants: [], problems: [],
};
const generated = (ids = [id, second]) => ({
  success: true, groups: 1, form: 'transcricao', data: [{ ...item, sources: ids.map(conversationId => ({
    conversationId, excerpt: text, fromTranscription: true,
  })) }],
});
const request = (body: object) => new NextRequest('http://localhost/api', {
  method: 'POST', body: JSON.stringify(body),
});
const selection = () => request({ mode: 'selection', conversationIds: [second, id] });

describe.skipIf(!postgresAvailable)('publicação em PostgreSQL descartável', () => {
  let pool: import('pg').Pool;
  let analyze: typeof import('@/app/api/opportunities/analyze/route').POST;
  let processOne: typeof import('@/app/api/process/route').POST;
  let plaud: typeof import('@/app/api/plaud/analyze/route').POST;
  beforeAll(async () => {
    local = await createTestPostgres();
    pool = local.pool;
    ({ POST: analyze } = await import('@/app/api/opportunities/analyze/route'));
    ({ POST: processOne } = await import('@/app/api/process/route'));
    ({ POST: plaud } = await import('@/app/api/plaud/analyze/route'));
  }, 30000);

  afterAll(async () => { await local?.close(); }, 15000);

  beforeEach(async () => {
    vi.resetAllMocks();
    await pool.query(`TRUNCATE app_mining_runs, meetings, app_opportunities, app_opportunity_sources CASCADE;
      ALTER TABLE app_opportunity_sources DROP CONSTRAINT IF EXISTS reject_source;
      ALTER TABLE app_mining_runs DROP CONSTRAINT IF EXISTS reject_receipt;`);
    await pool.query(`INSERT INTO meetings(id,title,meeting_date,status,source,transcription,metadata)
      VALUES ($1,'A',current_date,'summarized','plaud',$3,jsonb_build_object('original',true,'plaud_file_id',$4::text)),
             ($2,'B',current_date,'summarized','plaud',$3,'{}')`, [id, second, text, 'of_' + fileId]);
    await pool.query("INSERT INTO summaries(meeting_id,summary_text) VALUES($1,'Original')", [id]);
    batch.mockResolvedValue(generated());
    processAi.mockResolvedValue({ success: true, data: ai });
    remote.mockResolvedValue({ file: { id: fileId }, transcript: text, summary: '', topics: [] });
  });

  it('prévia de 41 conversas com a mesma data permite retomar sem repetir nem cobrar IA', async () => {
    await pool.query(`INSERT INTO meetings(title,meeting_date,status,transcription)
      SELECT 'Teste','2025-05-01','summarized','Texto' FROM generate_series(1,41);
      INSERT INTO meetings(title,meeting_date,status,transcription) VALUES ('Vazia','2025-05-01','summarized',E'\\t\\n')`);
    const period = { mode: 'period', from: '2025-05-01', to: '2025-05-01' };
    const first = await (await analyze(request({ ...period, preview: true }))).json();
    expect(first).toMatchObject({ selected: 40, eligible: 41 });
    const next = { ...period, cursor: first.nextCursor };
    expect(await (await analyze(request({ ...next, preview: true }))).json())
      .toMatchObject({ selected: 1, eligible: 1, nextCursor: null });
    expect(await (await analyze(request(next))).json()).toMatchObject({ processed: 0 });
    expect(batch).not.toHaveBeenCalled();
  });

  it('exclui da fila a origem primária sem vínculo secundário', async () => {
    await pool.query("INSERT INTO app_opportunities(id,conversation_id,title,pain,type,score) VALUES ('legacy',$1,'A','B','sistema',1)",[id]);
    const res = await analyze(request({ mode: 'pending', preview: true }));
    expect(await res.json()).toMatchObject({ selected: 1, eligible: 1 });
  });

  const counts = async () => (await pool.query(`SELECT
    (SELECT count(*)::int FROM app_opportunities) AS business,
    (SELECT count(*)::int FROM app_opportunity_sources) AS sources,
    (SELECT count(*)::int FROM app_mining_runs) AS runs`)).rows[0];
  const reject = (source: string) => pool.query(`ALTER TABLE app_opportunity_sources
    ADD CONSTRAINT reject_source CHECK (conversation_id <> '${source}')`);

  it('falha na segunda fonte desfaz o lote e a reserva, repetição publica uma única vez', async () => {
    await reject(second);
    expect((await analyze(selection())).status).toBe(500);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
    await pool.query('ALTER TABLE app_opportunity_sources DROP CONSTRAINT reject_source');
    expect((await analyze(selection())).status).toBe(200);
    const replay = await analyze(request({ mode: 'selection', conversationIds: [id, second] }));
    expect(await replay.json()).toMatchObject({ cached: true, skipped: 1 });
    expect(batch).toHaveBeenCalledTimes(2);
    expect(await counts()).toEqual({ business: 1, sources: 2, runs: 1 });
  });

  it('repara o órfão e amplia a evidência mantendo prioridade, notas e decisão', async () => {
    await pool.query(`INSERT INTO app_opportunities (id,conversation_id,title,pain,type,priority,notes,status,score)
      VALUES ('legado',$1,'Ferramenta','Retrabalho','sistema','alta','manter','aceita',80)`, [id]);
    batch.mockResolvedValueOnce(generated([id]));
    expect((await analyze(request({ mode: 'single', conversationId: id }))).status).toBe(200);
    expect(await counts()).toMatchObject({ business: 1, sources: 1 });
    expect((await analyze(selection())).status).toBe(200);
    expect(await counts()).toMatchObject({ business: 1, sources: 2 });
    expect((await pool.query('SELECT * FROM app_opportunities')).rows[0])
      .toMatchObject({ id: 'legado', priority: 'alta', notes: 'manter', status: 'aceita' });
    await pool.query('DELETE FROM app_opportunity_sources WHERE conversation_id=$1', [second]);
    expect((await analyze(selection())).status).toBe(200);
    expect(await counts()).toMatchObject({ business: 1, sources: 2 });
  });

  it('não promove a referência repetida, mesmo se a IA a devolver como duas fontes', async () => {
    batch.mockResolvedValue(generated([id, id]));
    expect((await analyze(selection())).status).toBe(200);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 1 });
    await analyze(selection());
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('recusa classificação alterada enquanto o modelo processa', async () => {
    batch.mockImplementation(async () => {
      await pool.query("UPDATE conversations SET type='treinamento' WHERE id=$1", [id]);
      return generated();
    });
    expect((await analyze(selection())).status).toBe(409);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
  });

  it('não publica fora do período se a data mudar durante a inferência', async () => {
    await pool.query("UPDATE meetings SET meeting_date='2026-01-01'");
    batch.mockImplementation(async () => {
      await pool.query("UPDATE meetings SET meeting_date='2026-01-02' WHERE id=$1", [id]);
      return generated();
    });
    const response = await analyze(request({ mode: 'period', from: '2026-01-01', to: '2026-01-01' }));
    expect(response.status).toBe(409);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
  });

  it('a repetição de uma rodada substituída não mistura respostas de duas análises', async () => {
    const post = (runId: string) => processOne(request({ conversationId: id, runId }));
    expect((await post(id)).status).toBe(200);
    processAi.mockResolvedValueOnce({ success: true, data: { ...ai, summary: 'Segunda', opportunities: [] } });
    expect((await post(second)).status).toBe(200);
    expect((await post(id)).status).toBe(409);
    expect(await (await post(second)).json()).toMatchObject({ data: {
      aiAnalysis: { summary: 'Segunda' }, opportunities: [],
    } });
    expect(processAi).toHaveBeenCalledTimes(2);
  });

  it('uma reserva paralela não consome IA nem publica em duplicidade', async () => {
    let concurrentStatus = 0;
    batch.mockImplementationOnce(async () => {
      concurrentStatus = (await analyze(selection())).status;
      return generated();
    });
    expect((await analyze(selection())).status).toBe(200);
    expect(concurrentStatus).toBe(409);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual({ business: 1, sources: 2, runs: 1 });
  });

  it('a falha na fonte individual não publica status ou análise parcial e o Plaud reutiliza o sucesso', async () => {
    await pool.query("UPDATE meetings SET status='received' WHERE id=$1", [id]);
    await reject(id);
    const post = () => processOne(request({ conversationId: id }));
    expect((await post()).status).toBe(500);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
    expect((await pool.query('SELECT status,metadata FROM meetings WHERE id=$1', [id])).rows[0])
      .toEqual({ status: 'received', metadata: { original: true, plaud_file_id: 'of_' + fileId } });
    await pool.query('ALTER TABLE app_opportunity_sources DROP CONSTRAINT reject_source');
    expect((await post()).status).toBe(200);
    const replay = await plaud(request({ fileId }));
    expect(await replay.json()).toMatchObject({ data: {
      conversation: { type: 'reuniao', summary: 'Original', status: 'processado' },
      aiAnalysis: { summary: 'Análise' },
    } });
    expect(processAi).toHaveBeenCalledTimes(2);
    expect(await counts()).toEqual({ business: 1, sources: 1, runs: 1 });
    expect((await pool.query('SELECT excerpt FROM app_opportunity_sources')).rows[0].excerpt).toBe('[fala] ' + text);
  });

  it('a falha no recibo desfaz inclusive a atualização da view e dos metadados na fila', async () => {
    const { processPendingConversations } = await import('@/lib/plaud/process-pending');
    await pool.query("UPDATE meetings SET status='received' WHERE id=$1", [id]);
    await pool.query('ALTER TABLE app_mining_runs ADD CONSTRAINT reject_receipt CHECK (receipt IS NULL)');
    expect(await processPendingConversations()).toEqual({ failed: 1, processed: 0 });
    expect((await pool.query('SELECT status,metadata FROM meetings WHERE id=$1', [id])).rows[0])
      .toEqual({ status: 'received', metadata: { original: true, plaud_file_id: 'of_' + fileId } });
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
    await pool.query('ALTER TABLE app_mining_runs DROP CONSTRAINT reject_receipt');
    expect(await processPendingConversations()).toEqual({ failed: 0, processed: 1 });
    expect(await counts()).toEqual({ business: 1, sources: 1, runs: 1 });
  });

  it('uma reserva expirada pode ser retomada sem o primeiro processo sobrescrever o segundo', async () => {
    batch.mockImplementationOnce(async () => {
      await pool.query("UPDATE app_mining_runs SET expires_at=now() - interval '1 minute'");
      expect((await analyze(selection())).status).toBe(200);
      return { ...generated(), data: [] };
    });
    expect((await analyze(selection())).status).toBe(409);
    expect(await counts()).toEqual({ business: 1, sources: 2, runs: 1 });
    expect(await (await analyze(selection())).json()).toMatchObject({ cached: true, skipped: 1 });
    expect(batch).toHaveBeenCalledTimes(2);
  });

  it('um upload processado preserva a decisão manual e pode ter zero oportunidades', async () => {
    await pool.query("UPDATE meetings SET source='upload', status='received' WHERE id=$1", [id]);
    processAi.mockResolvedValue({ success: true, data: { ...ai, opportunities: [] } });
    for (let i = 0; i < 2; i++) {
      const response = await processOne(request({ conversationId: id }));
      expect(await response.json()).toMatchObject({ data: {
        conversation: { type: 'reuniao', summary: 'Análise', status: 'processado' }, opportunities: [],
      } });
    }
    expect(processAi).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 1 });
  });

  it('um período com 41 elegíveis informa o recorte e rejeita seleção manual acima do teto', async () => {
    await pool.query(`INSERT INTO meetings(id,transcription,status,meeting_date)
      SELECT gen_random_uuid(),'Teste','summarized',current_date FROM generate_series(1,39)`);
    batch.mockResolvedValue({ success: true, groups: 1, form: 'transcricao', data: [] });
    const period = { mode: 'period', from: '2000-01-01', to: '2100-01-01' };
    const preview = await (await analyze(request({ ...period, preview: true }))).json();
    expect(preview).toMatchObject({ selected: 40, eligible: 41 });
    expect(batch).not.toHaveBeenCalled();
    const response = await (await analyze(request(period))).json();
    expect(response).toMatchObject({ processed: 40, eligible: 41 });
    const continuation = await (await analyze(request({ ...period, preview: true, cursor: response.nextCursor }))).json();
    expect(continuation).toEqual({ eligible: 1, selected: 1, nextCursor: null });
    const ids = (await pool.query('SELECT id FROM meetings')).rows.map(row => row.id);
    expect((await analyze(request({ mode: 'selection', conversationIds: ids }))).status).toBe(400);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('duas persistências concorrentes de uma paráfrase geram um vínculo sem aspas', async () => {
    const { persistTranscriptionResult } = await import('@/lib/ai/persist-result');
    const save = () => persistTranscriptionResult(id, { ...ai, opportunities: [{ ...item, excerpt: 'Resumo inventado.' }] });
    await Promise.all([save(), save()]);
    expect(await counts()).toMatchObject({ business: 1, sources: 1 });
    expect((await pool.query('SELECT excerpt FROM app_opportunity_sources')).rows[0].excerpt).toBe('Resumo inventado.');
  });
});
