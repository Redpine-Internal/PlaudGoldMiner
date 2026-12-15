import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listFiles: vi.fn(),
  ingestPlaudFile: vi.fn(),
  stagePlaudFile: vi.fn(),
  processPendingConversations: vi.fn(),
  startIngestRun: vi.fn(),
  finishIngestRun: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  dbQuery: vi.fn(),
}));

vi.mock('@/lib/plaud/client', () => ({ listFiles: mocks.listFiles, getFileContent: vi.fn() }));
vi.mock('@/lib/plaud/ingest', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/plaud/ingest')>(),
  ingestPlaudFile: mocks.ingestPlaudFile,
  stagePlaudFile: mocks.stagePlaudFile,
}));
vi.mock('@/lib/plaud/process-pending', () => ({
  processPendingConversations: mocks.processPendingConversations,
}));
vi.mock('@/lib/plaud/run-log', () => ({
  startIngestRun: mocks.startIngestRun,
  finishIngestRun: mocks.finishIngestRun,
}));
vi.mock('@/lib/plaud/classify-pending-sides', () => ({
  classifyPendingSpeakerSides: vi.fn().mockResolvedValue({ classified: 0, skipped: 0, failed: 0, unusable: 0 }),
}));
vi.mock('@/lib/db', () => ({ pool: { connect: mocks.connect, query: mocks.dbQuery } }));
vi.mock('@/lib/plaud/tokens', () => ({ PlaudAuthError: class PlaudAuthError extends Error {} }));

const { IngestAlreadyRunningError, runFullIngest } = await import('@/lib/plaud/ingest-all');

const file = (id: string) => ({
  id,
  name: `Conversa ${id}`,
  created_at: '2026-09-08T12:00:00Z',
  start_at: '2026-09-08T12:00:00Z',
  duration: 120_000,
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PLAUD_INGEST_MIN_INTERVAL_MS = '0';
  mocks.query.mockReset().mockImplementation(async (sql: string) => ({
    rows: sql.includes('pg_try_advisory_lock') ? [{ locked: true }] : [],
  }));
  mocks.connect.mockResolvedValue({ query: mocks.query, release: vi.fn() });
  mocks.startIngestRun.mockResolvedValue('run-1');
  mocks.finishIngestRun.mockResolvedValue(undefined);
  mocks.processPendingConversations.mockResolvedValue({ processed: 0, failed: 0 });
});

describe('guarda-corpo de criação em massa', () => {
  it('confere 20 + 1 quando o servidor limita a página a 20', async () => {
    mocks.listFiles.mockResolvedValueOnce({
      page: 1, page_size: 20, data: Array.from({ length: 20 }, (_, i) => file(String(i))),
    }).mockResolvedValueOnce({ page: 2, page_size: 20, data: [file('outra')] });
    await expect(runFullIngest('cron')).rejects.toThrow(/21 de 21/);
    expect(mocks.listFiles).toHaveBeenLastCalledWith(2, 20);
    expect(mocks.stagePlaudFile).not.toHaveBeenCalled();
  });

  it('falha sem gravar quando o Plaud devolve outra página', async () => {
    mocks.listFiles.mockResolvedValueOnce({ page: 2, page_size: 50, data: [file('outra')] });
    await expect(runFullIngest('manual')).rejects.toThrow(/Paginação/);
    expect(mocks.stagePlaudFile).not.toHaveBeenCalled();
  });

  it('bloqueia 21 de 21 sem gravar, mesmo em base vazia e ao repetir', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `of_file-${i}`);
    mocks.listFiles.mockResolvedValue({ data: ids.map(file) });

    for (const trigger of ['cron', 'manual'] as const) {
      await expect(runFullIngest(trigger)).rejects.toThrow(/21 de 21.*idempotência/i);
      expect(mocks.finishIngestRun).toHaveBeenLastCalledWith('run-1', expect.objectContaining({
        ok: false, summary: expect.objectContaining({ total: 21, created: 0, updated: 0, skipped: 0 }),
      }));
    }
    expect(mocks.stagePlaudFile).not.toHaveBeenCalled();
    expect(mocks.ingestPlaudFile).not.toHaveBeenCalled();
    expect(mocks.processPendingConversations).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('pg_advisory_unlock'))).toHaveLength(2);
  });

  it('não dilui 21 novas em 41 ao repetir IDs em páginas e formatos diferentes', async () => {
    const ids = Array.from({ length: 41 }, (_, i) => `file-${i}`);
    mocks.listFiles
      .mockResolvedValueOnce({ data: [...ids, ...ids.slice(0, 9)].map(file) })
      .mockResolvedValueOnce({ data: ids.slice(0, 20).map(id => file(`of_${id}`)) });
    mocks.query.mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: ids.slice(0, 20).map(key => ({ key })) });

    await expect(runFullIngest('cron')).rejects.toThrow(/21 de 41/);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('ANY'), [ids]);
    expect(mocks.stagePlaudFile).not.toHaveBeenCalled();
  });

  it('não grava dados parciais quando falha a listagem da segunda página', async () => {
    mocks.listFiles
      .mockResolvedValueOnce({ data: Array.from({ length: 50 }, (_, i) => file(String(i))) })
      .mockRejectedValueOnce(new Error('Falha de paginação'));
    await expect(runFullIngest('manual')).rejects.toThrow(/Falha de paginação/);
    expect(mocks.stagePlaudFile).not.toHaveBeenCalled();
  });

  it('permite 21 de 42 e só autoriza criar os IDs previstos', async () => {
    const ids = Array.from({ length: 42 }, (_, i) => `file-${i}`);
    mocks.listFiles.mockResolvedValue({ data: [...ids, 'of_file-0'].map(file) });
    mocks.query.mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: ids.slice(0, 21).map(key => ({ key })) });
    mocks.stagePlaudFile.mockImplementation(async (f, { allowCreate }) => ({
      fileId: f.id, meetingId: `m-${f.id}`, outcome: allowCreate ? 'created' : 'skipped', needsContent: false,
    }));

    const result = await runFullIngest('cron');
    expect(result.ingest).toMatchObject({ total: 42, created: 21, skipped: 21 });
    expect(mocks.stagePlaudFile).toHaveBeenCalledWith(file('of_file-0'), { allowCreate: false });
    expect(mocks.stagePlaudFile).toHaveBeenCalledWith(file('file-21'), { allowCreate: true });
  });

  it('não interfere numa reconciliação normal, em que quase tudo já existe', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `file-${i}`);
    mocks.query.mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: ids.map(key => ({ key })) });
    mocks.listFiles.mockResolvedValue({ data: ids.map(file), page: 1, page_size: 50 });
    mocks.stagePlaudFile.mockImplementation(async (f: { id: string }) => ({
      fileId: f.id, meetingId: `m-${f.id}`, outcome: 'skipped', needsContent: false,
    }));

    const result = await runFullIngest('cron');
    expect(result.ingest.created).toBe(0);
    expect(result.ingest.skipped).toBe(40);
  });

  it('permite a primeira carga, quando o acervo ainda é pequeno', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `file-${i}`);
    mocks.listFiles.mockResolvedValue({ data: ids.map(file), page: 1, page_size: 50 });
    mocks.stagePlaudFile.mockImplementation(async (f: { id: string }) => ({
      fileId: f.id, meetingId: `m-${f.id}`, outcome: 'created', needsContent: false,
    }));

    const result = await runFullIngest('manual');
    expect(result.ingest.created).toBe(20);
  });
});

describe('runFullIngest', () => {
  it('consulta detalhes apenas dos registros sem transcrição e reporta os pendentes', async () => {
    mocks.listFiles.mockResolvedValue({ data: [file('ready'), file('pending')], page: 1, page_size: 50 });
    mocks.stagePlaudFile
      .mockResolvedValueOnce({
        fileId: 'ready', meetingId: 'meeting-ready', outcome: 'skipped', needsContent: false,
      })
      .mockResolvedValueOnce({
        fileId: 'pending', meetingId: 'meeting-pending', outcome: 'created',
        reason: 'aguardando transcrição do Plaud', needsContent: true,
      });
    mocks.ingestPlaudFile.mockResolvedValue({
      fileId: 'pending', meetingId: 'meeting-pending', outcome: 'skipped',
      reason: 'aguardando transcrição do Plaud',
    });

    const result = await runFullIngest('manual');

    expect(mocks.ingestPlaudFile).toHaveBeenCalledOnce();
    expect(mocks.ingestPlaudFile).toHaveBeenCalledWith('pending', expect.objectContaining({ allowCreate: false }));
    expect(result.ingest).toMatchObject({
      total: 2,
      created: 1,
      updated: 0,
      skipped: 1,
      awaitingTranscription: 1,
      errors: [],
    });
    expect(mocks.finishIngestRun).toHaveBeenCalledWith('run-1', expect.objectContaining({ ok: true }));
  });

  it('mantém no log todas as criações confirmadas se o primeiro detalhe falhar por autenticação', async () => {
    const { PlaudAuthError } = await import('@/lib/plaud/tokens');
    mocks.listFiles.mockResolvedValue({ data: [file('a'), file('b')] });
    mocks.stagePlaudFile.mockImplementation(async f => ({
      fileId: f.id, meetingId: `m-${f.id}`, outcome: 'created', needsContent: true,
    }));
    mocks.ingestPlaudFile.mockRejectedValueOnce(new PlaudAuthError('Sessão expirada'));

    await expect(runFullIngest('cron')).rejects.toThrow(/Sessão expirada/);
    expect(mocks.finishIngestRun).toHaveBeenCalledWith('run-1', expect.objectContaining({
      ok: false, summary: expect.objectContaining({ total: 2, created: 2 }),
    }));
  });

  it('impede duas varreduras completas ao mesmo tempo', async () => {
    const release = vi.fn();
    mocks.connect.mockResolvedValue({
      query: vi.fn().mockResolvedValue({ rows: [{ locked: false }] }),
      release,
    });

    await expect(runFullIngest('cron')).rejects.toBeInstanceOf(IngestAlreadyRunningError);

    expect(mocks.startIngestRun).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('status do acervo', () => {
  it('conta cada gravação uma vez e retorna apenas os IDs remotos ausentes', async () => {
    const { GET } = await import('@/app/api/plaud/ingest/status/route');
    mocks.listFiles.mockResolvedValue({ data: ['of_a', 'of_b', 'b', 'of_c'].map(file) });
    mocks.dbQuery.mockResolvedValueOnce({ rows: [
      { pf: 'a', has_transcription: true },
      { pf: 'of_a', has_transcription: false },
      { pf: 'b', has_transcription: false },
    ] }).mockResolvedValueOnce({ rows: [] });

    const response = await GET();
    expect((await response.json()).data).toMatchObject({
      plaudTotal: 3, inDatabase: 2, withTranscription: 1, awaitingTranscription: 1,
      missingCount: 1, missingIds: ['of_c'],
    });
  });
});
