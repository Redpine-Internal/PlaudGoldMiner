import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptionResult } from '@/lib/ai/prompts/process-transcription';

// Nunca usa a conexão da aplicação. O cluster de testes só escuta em socket
// Unix no diretório privado do processo e não herda opções PG* do ambiente.
const { batch, processAi, remote } = vi.hoisted(() => ({
  batch: vi.fn(), processAi: vi.fn(), remote: vi.fn(),
}));
let host: string;
vi.mock('@/lib/db', async () => {
  const { Pool } = await import('pg');
  const { drizzle } = await import('drizzle-orm/node-postgres');
  if (!host?.startsWith('/tmp/pgm-test-')) throw new Error('Socket de teste ausente');
  const pool = new Pool({ host, port: 5432, database: 'postgres', user: 'tester', ssl: false });
  return { pool, db: drizzle(pool) };
});
vi.mock('@/lib/ai/services/opportunity-batch-analyzer', () => ({ analyzeOpportunityBatch: batch }));
vi.mock('@/lib/ai/services/transcription-processor', () => ({ processTranscription: processAi }));
vi.mock('@/lib/plaud/client', () => ({ getFileContent: remote }));

const available = process.getuid?.() !== 0 && ['initdb', 'pg_ctl'].every(cmd =>
  spawnSync(cmd, ['--version']).status === 0);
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
  success: true, groups: 1, data: [{ ...item, sources: ids.map(conversationId => ({
    conversationId, excerpt: text, fromTranscription: true,
  })) }],
});
const request = (body: object) => new NextRequest('http://localhost/api', {
  method: 'POST', body: JSON.stringify(body),
});
const selection = () => request({ mode: 'selection', conversationIds: [second, id] });

describe.skipIf(!available)('publicação em PostgreSQL descartável', () => {
  let pool: import('pg').Pool;
  let analyze: typeof import('@/app/api/opportunities/analyze/route').POST;
  let processOne: typeof import('@/app/api/process/route').POST;
  let plaud: typeof import('@/app/api/plaud/analyze/route').POST;
  let started = false;
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', PATH: process.env.PATH, LC_ALL: 'C' };

  beforeAll(async () => {
    host = mkdtempSync('/tmp/pgm-test-');
    execFileSync('initdb', ['-U', 'tester', '-D', host + '/db', '-E', 'UTF8', '-A', 'trust'], { env });
    execFileSync('pg_ctl', ['-D', host + '/db', '-l', host + '/server.log',
      '-o', `-h '' -p 5432 -k ${host}`, '-w', 'start'], { env });
    started = true;
    ({ pool } = await import('@/lib/db'));
    ({ POST: analyze } = await import('@/app/api/opportunities/analyze/route'));
    ({ POST: processOne } = await import('@/app/api/process/route'));
    ({ POST: plaud } = await import('@/app/api/plaud/analyze/route'));
    await pool.query(readFileSync('scripts/migrations/2026-12-15-mining-runs.sql', 'utf8'));
    await pool.query(`
      CREATE TABLE meetings (id uuid PRIMARY KEY, title text DEFAULT 'Reunião', date date DEFAULT CURRENT_DATE,
        duration text, type text DEFAULT 'reuniao', status text DEFAULT 'processado', transcription text,
        summary text DEFAULT 'Original', topics text, participants text, tags text, source text DEFAULT 'plaud',
        source_file_id text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
        metadata jsonb DEFAULT '{"original": true}');
      CREATE VIEW conversations AS SELECT * FROM meetings;
      CREATE FUNCTION publish_view() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE meetings SET status=NEW.status, title=NEW.title, transcription=NEW.transcription,
          summary=NEW.summary, topics=NEW.topics, participants=NEW.participants, updated_at=now()
        WHERE id=OLD.id;
        RETURN NEW;
      END $$;
      CREATE TRIGGER write_conversation INSTEAD OF UPDATE ON conversations
        FOR EACH ROW EXECUTE FUNCTION publish_view();
      CREATE TABLE app_opportunities (id text PRIMARY KEY, conversation_id uuid, title text, pain text,
        context text, score real, type text, subtype text, generated_idea text, status text, priority text,
        notes text, tags text, created_at timestamptz DEFAULT now());
      CREATE TABLE app_opportunity_sources (id text PRIMARY KEY, opportunity_id text REFERENCES app_opportunities,
        conversation_id text, excerpt text, created_at timestamptz DEFAULT now(), UNIQUE(opportunity_id,conversation_id));
    `);
  }, 30000);

  afterAll(async () => {
    await pool?.end();
    if (started) execFileSync('pg_ctl', ['-D', host + '/db', '-m', 'fast', '-w', 'stop'], { env });
    if (host) rmSync(host, { recursive: true, force: true });
  }, 15000);

  beforeEach(async () => {
    vi.resetAllMocks();
    await pool.query(`TRUNCATE app_mining_runs, meetings, app_opportunities, app_opportunity_sources;
      ALTER TABLE app_opportunity_sources DROP CONSTRAINT IF EXISTS reject_source;
      ALTER TABLE app_mining_runs DROP CONSTRAINT IF EXISTS reject_receipt;`);
    await pool.query(`INSERT INTO meetings(id,transcription,source_file_id)
      VALUES ($1,$3,$4), ($2,$3,NULL)`, [id, second, text, 'of_' + fileId]);
    batch.mockResolvedValue(generated());
    processAi.mockResolvedValue({ success: true, data: ai });
    remote.mockResolvedValue({ file: { id: fileId }, transcript: text, summary: '', topics: [] });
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
    await pool.query(`INSERT INTO app_opportunities (id,conversation_id,title,pain,type,priority,notes,status)
      VALUES ('legado',$1,'Ferramenta','Retrabalho','sistema','alta','manter','aceita')`, [id]);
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
      await pool.query("UPDATE meetings SET type='treinamento' WHERE id=$1", [id]);
      return generated();
    });
    expect((await analyze(selection())).status).toBe(409);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
  });

  it('não publica fora do período se a data mudar durante a inferência', async () => {
    await pool.query("UPDATE meetings SET date='2026-01-01'");
    batch.mockImplementation(async () => {
      await pool.query("UPDATE meetings SET date='2026-01-02' WHERE id=$1", [id]);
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
    await pool.query("UPDATE meetings SET status='pendente' WHERE id=$1", [id]);
    await reject(id);
    const post = () => processOne(request({ conversationId: id }));
    expect((await post()).status).toBe(500);
    expect(await counts()).toEqual({ business: 0, sources: 0, runs: 0 });
    expect((await pool.query('SELECT status,metadata FROM meetings WHERE id=$1', [id])).rows[0])
      .toEqual({ status: 'pendente', metadata: { original: true } });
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
    await pool.query("UPDATE meetings SET status='pendente' WHERE id=$1", [id]);
    await pool.query('ALTER TABLE app_mining_runs ADD CONSTRAINT reject_receipt CHECK (receipt IS NULL)');
    expect(await processPendingConversations()).toEqual({ failed: 1, processed: 0 });
    expect((await pool.query('SELECT status,metadata FROM meetings WHERE id=$1', [id])).rows[0])
      .toEqual({ status: 'pendente', metadata: { original: true } });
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
    await pool.query("UPDATE meetings SET source='upload', status='pendente' WHERE id=$1", [id]);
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
    await pool.query(`INSERT INTO meetings(id,transcription)
      SELECT gen_random_uuid(),'Teste' FROM generate_series(1,39)`);
    batch.mockResolvedValue({ success: true, groups: 1, data: [] });
    const response = await analyze(request({ mode: 'period', from: '2000-01-01', to: '2100-01-01' }));
    expect(await response.json()).toMatchObject({ processed: 40, eligible: 41 });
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
