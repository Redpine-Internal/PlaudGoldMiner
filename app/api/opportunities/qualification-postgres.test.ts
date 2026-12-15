import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { createTestPostgres, postgresAvailable } from '@/lib/db/test-postgres';
import { appSourcesSql } from '@/lib/human-review/app-sample';
import { themeBoardQuery } from '@/lib/business-themes/board-query';

const { classify, judge } = vi.hoisted(() => ({ classify: vi.fn(), judge: vi.fn() }));
let cluster: Awaited<ReturnType<typeof createTestPostgres>>;
vi.mock('@/lib/db', () => ({ get pool() { return cluster.pool; } }));
vi.mock('@/lib/qualification/judge', () => ({ qualify: judge }));
vi.mock('@/lib/ai/services/speaker-side', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ai/services/speaker-side')>(), classifySpeakerSides: classify,
}));

import { GET, POST } from '@/app/api/opportunities/[id]/qualification/route';
import { GET as list } from '@/app/api/opportunities/route';
import { GET as dashboard } from '@/app/api/dashboard/route';

const context = { params: Promise.resolve({ id: 'negocio' }) };
const url = 'http://localhost/api/opportunities';
const read = async () => (await GET(new Request(url), context)).json();
const post = (revision: string) => POST(new Request(url, {
  method: 'POST', body: JSON.stringify({ revision }),
}), context);
const items = async (query = '') => (await list(new NextRequest(url + '?' + query))).json();
const first = '12345678-0000-4000-b000-000000000001';
const other = '12345678-0000-4000-b000-000000000002';
const pain = 'Temos atrasos na entrega.';
const text = 'Speaker 1: Como controlam os prazos?\nSpeaker 2: ' + pain;
const sides = [{ label: 'Speaker 1', side: 'consultoria' }, { label: 'Speaker 2', side: 'cliente' }];
const decision = { category: 'dor', attribution: 'marcado', answers: { A1: pain }, trigger: false, intent: false, modality: 'consultivo' };

describe.skipIf(!postgresAvailable)('FR-12 no PostgreSQL', () => {
  beforeAll(async () => { cluster = await createTestPostgres(); }, 30000);
  afterAll(async () => { vi.unstubAllEnvs(); await cluster?.close(); }, 15000);
  beforeEach(async () => {
    vi.stubEnv('COMMERCIAL_QUALIFICATION_ENABLED', 'true');
    vi.resetAllMocks();
    classify.mockResolvedValue({ success: true, sides });
    judge.mockResolvedValue(decision);
    await cluster.pool.query(`TRUNCATE meetings, app_opportunities, app_business_themes CASCADE;
      INSERT INTO meetings(id, title, transcription, status, meeting_date)
        VALUES ('${first}', 'Principal', '${text}', 'summarized', '2026-01-01'),
               ('${other}', 'Alternativa', 'Outra transcrição', 'summarized', '2026-02-01');
      INSERT INTO app_opportunities(id,conversation_id,title,pain,score,type)
        VALUES ('negocio','${first}','Entrega','Atraso',12,'produto');
      INSERT INTO app_opportunity_sources(id,opportunity_id,conversation_id) VALUES ('s','negocio','${other}');
      INSERT INTO app_business_themes(id,name) VALUES ('tema','Um tema');
      INSERT INTO app_business_theme_members(opportunity_id,theme_id) VALUES ('negocio','tema');`);
  });

  it('migração idempotente, proteção por linha e desativação sem dependência da tabela', async () => {
    await cluster.pool.query(readFileSync('scripts/migrations/2026-12-15-qualification.sql', 'utf8'));
    const result = await cluster.pool.query("SELECT relrowsecurity FROM pg_class WHERE relname='app_opportunity_qualifications'");
    expect(result.rows[0].relrowsecurity).toBe(true);
    vi.stubEnv('COMMERCIAL_QUALIFICATION_ENABLED', 'false');
    expect(await read()).toEqual({ enabled: false });
    expect((await post('qualquer')).status).toBe(403);
    expect((await items()).data[0].qualification).toBeUndefined();
    expect(judge).not.toHaveBeenCalled();
  });

  it('mantém a mesma revisão no manifesto e na API com vínculos legados inválidos e empate de datas', async () => {
    const third = '12345678-0000-4000-b000-000000000003';
    await cluster.pool.query(`INSERT INTO meetings(id,title,transcription,meeting_date)
      VALUES ($1,'Terceira','Terceiro relato','2026-02-01')`, [third]);
    await cluster.pool.query(`INSERT INTO app_opportunity_sources(id,opportunity_id,conversation_id)
      VALUES ('a','negocio',$1),('b','negocio','legado'),('c','negocio',null),('d','negocio',$2)`, [third, first]);
    const compare = async (meetingId: string) => {
      const { data } = await read();
      expect(data.meetingId).toBe(meetingId);
      expect((await cluster.pool.query(appSourcesSql())).rows)
        .toEqual([{ id: 'negocio', meetingId, sourceRevision: data.revision }]);
    };
    await compare(first);
    await cluster.pool.query("UPDATE meetings SET transcription='   ' WHERE id=$1", [first]);
    await compare(other);
    await cluster.pool.query('UPDATE app_opportunities SET conversation_id=null');
    await compare(other);
    await cluster.pool.query("UPDATE meetings SET metadata='{\"type\":\"treinamento\"}' WHERE id=$1", [other]);
    await compare(third);
    await cluster.pool.query("UPDATE app_opportunities SET status='descartada'");
    expect((await cluster.pool.query(appSourcesSql())).rows).toEqual([]);
  });

  it('invalida o cache apenas quando muda a citação da fonte escolhida', async () => {
    const { data } = await read();
    await cluster.pool.query('UPDATE app_opportunity_sources SET excerpt=$1', [pain]);
    expect((await post(data.revision)).status).toBe(200);
    expect(judge.mock.calls[0][0].excerpt).toBeNull();
    await cluster.pool.query(`INSERT INTO app_opportunity_sources(id,opportunity_id,conversation_id,excerpt)
      VALUES ('direta','negocio',$1,$2)`, [first, pain]);
    const fresh = (await read()).data;
    expect(fresh.result).toBeNull();
    expect(JSON.stringify(fresh)).not.toContain(pain);
    expect((await post(data.revision)).status).toBe(409);
    expect((await post(fresh.revision)).status).toBe(200);
    expect(judge.mock.calls[1][0].excerpt).toBe(pain);
  });

  it('usa uma única fonte e persiste intervalos sem replicar falas, com cache', async () => {
    const { data } = await read();
    expect(data).toMatchObject({ result: null, meetingId: first });
    expect(JSON.stringify(data)).not.toContain(pain);
    expect(judge).not.toHaveBeenCalled();
    expect((await post(data.revision)).status).toBe(200);
    expect((await post(data.revision)).status).toBe(200);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge.mock.calls[0][0].transcription).toBe(text);
    const saved = await cluster.pool.query('SELECT * FROM app_opportunity_qualifications');
    expect(JSON.stringify(saved.rows)).not.toContain(pain);
    expect((await read()).data.result).toEqual(decision);
    const page = await items('attribution=marcado&view=tema&minScore=95');
    expect(page.data[0].qualification).toEqual({ meetingId: first, category: 'dor', attribution: 'marcado' });
    expect(page.counts.nova).toBe(1);
    expect((await items('attribution=inferido')).total).toBe(0);
    await cluster.pool.query("DELETE FROM app_opportunities WHERE id='negocio'");
    expect((await cluster.pool.query('SELECT * FROM app_opportunity_qualifications')).rowCount).toBe(0);
  });

  it('ignora lados sem revisão e invalida a avaliação quando a origem ou o papel muda', async () => {
    await cluster.pool.query("UPDATE meetings SET metadata=jsonb_build_object('speaker_sides',$1::jsonb) WHERE id=$2",
      [JSON.stringify({ v: 1, sides, indeterminateShare: 0 }), first]);
    const { data } = await read();
    expect((await post(data.revision)).status).toBe(200);
    expect(classify).toHaveBeenCalledOnce();
    await cluster.pool.query("UPDATE meetings SET metadata=metadata||jsonb_build_object('speaker_sides_revision',md5(transcription)) WHERE id=$1", [first]);
    expect((await items('attribution=pendente')).total).toBe(1);
    expect((await post((await read()).data.revision)).status).toBe(200);
    expect(classify).toHaveBeenCalledOnce();
    await cluster.pool.query(`UPDATE meetings SET metadata='{"type":"treinamento"}' WHERE id=$1`, [first]);
    expect((await read()).data).toMatchObject({ meetingId: other, result: null });
    expect((await post(data.revision)).status).toBe(409);
    await cluster.pool.query('DELETE FROM app_opportunity_sources');
    expect((await read()).data).toBeNull();
    expect((await items()).total).toBe(0);
  });

  it('preserva o papel local verificado sem qualificar a conversa com cobertura insuficiente', async () => {
    const request = 'Podem enviar o orçamento?';
    const source = 'Speaker 1: ' + 'Fala sem atribuição. '.repeat(10) + '\nSpeaker 2: ' + request;
    const data = { v: 1, sides: [{ label: 'Speaker 1', side: 'indeterminado' }, sides[1]], indeterminateShare: 0.85 };
    await cluster.pool.query(`UPDATE meetings SET transcription=$1, metadata=jsonb_build_object(
      'speaker_sides', $2::jsonb, 'speaker_sides_revision', md5($1)) WHERE id=$3`,
    [source, JSON.stringify(data), first]);
    const { composeQualification } = await import('@/lib/qualification/engine');
    judge.mockImplementationOnce(input => composeQualification(input, { C2: request }, request));
    const response = await post((await read()).data.revision);
    expect(classify).not.toHaveBeenCalled();
    expect((await response.json()).data.result).toMatchObject({
      category: 'sem_atribuicao', answers: { C2: request }, intent: false, requestLinked: false,
    });
    expect((await items('attribution=proposta')).total).toBe(1);
  });

  it('mantém exposições auditáveis fora de totais, temas e painel', async () => {
    judge.mockResolvedValue({ ...decision, category: 'exposicao', answers: {} });
    expect((await post((await read()).data.revision)).status).toBe(200);
    expect((await items()).total).toBe(0);
    expect((await items('attribution=exposicao')).total).toBe(1);
    expect((await cluster.pool.query(themeBoardQuery().sql)).rowCount).toBe(0);
    const response = await dashboard();
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ pipeline: [], kpis: { opportunities: 0 } });
  });

  it('limita uma pista lexical ao detalhe sem alertar a lista', async () => {
    const line = 'Vou mandar a proposta de agenda.';
    await cluster.pool.query('UPDATE meetings SET transcription=$1 WHERE id=$2', [line, first]);
    judge.mockResolvedValue({ ...decision, answers: {}, proposalSpan: [0, line.length] });
    const response = await post((await read()).data.revision);
    expect((await response.json()).data.result.proposalExcerpt).toBe(line);
    expect((await items('attribution=proposta')).total).toBe(0);
  });

  it('recupera a referência comercial ainda fora do pipeline e invalida o trecho após edição', async () => {
    const line = 'Estamos comparando fornecedores.';
    await cluster.pool.query('UPDATE meetings SET transcription=$1 WHERE id=$2', [line, first]);
    judge.mockResolvedValue({ ...decision, category: 'exposicao', answers: { N1: line } });
    const response = await post((await read()).data.revision);
    expect((await response.json()).data.result.answers.N1).toBe(line);
    expect((await items()).total).toBe(0);
    const flagged = await items('attribution=proposta&view=tema');
    expect(flagged.data[0].qualification.proposalMention).toBe(true);
    expect(JSON.stringify(flagged)).not.toContain(line);
    await cluster.pool.query('UPDATE meetings SET transcription=$1 WHERE id=$2', [text, first]);
    expect((await items('attribution=proposta')).total).toBe(0);
    expect((await read()).data.result).toBeNull();
  });

  it('preserva o pedido do cliente mesmo sem confirmação da hipótese de dor', async () => {
    const ask = 'Vocês podem enviar um escopo?';
    await cluster.pool.query('UPDATE meetings SET transcription=$1 WHERE id=$2', [text + ' ' + ask, first]);
    judge.mockResolvedValue({ ...decision, category: 'mencao', answers: { C2: ask } });
    const response = await post((await read()).data.revision);
    expect((await response.json()).data.result).toMatchObject({ intent: false, answers: { C2: ask } });
    const flagged = await items('attribution=proposta');
    expect(flagged.data[0].qualification).toMatchObject({ request: true, requestLinked: false, category: 'mencao' });
    expect(JSON.stringify(flagged)).not.toContain(ask);
  });

  it('distingue na lista e no detalhe um pedido vinculado com evidência', async () => {
    const ask = 'Enviem o orçamento para o curso.';
    await cluster.pool.query('UPDATE meetings SET transcription=$1 WHERE id=$2', [text + ' ' + ask, first]);
    judge.mockResolvedValue({ ...decision, category: 'intencao', intent: true, requestLinked: true, answers: { C2: ask } });
    await post((await read()).data.revision);
    expect((await read()).data.result).toMatchObject({ requestLinked: true, answers: { C2: ask } });
    const flagged = await items('attribution=proposta');
    expect(flagged.data[0].qualification).toMatchObject({ request: true, requestLinked: true });
    expect(JSON.stringify(flagged)).not.toContain(ask);
  });

  it('não grava após indisponibilidade ou edição concorrente', async () => {
    const { data } = await read();
    judge.mockRejectedValueOnce(new Error('detalhe privado'));
    const failed = await post(data.revision);
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain('privado');
    judge.mockImplementationOnce(async () => {
      await cluster.pool.query("UPDATE app_opportunities SET pain='alterada'");
      return decision;
    });
    expect((await post(data.revision)).status).toBe(409);
    expect((await read()).data.result).toBeNull();
    expect((await cluster.pool.query('SELECT * FROM app_opportunity_qualifications')).rowCount).toBe(0);
  });
});
