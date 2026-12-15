import { describe, expect, it, vi } from 'vitest';
import type { ask, MixedAnswers } from '@/lib/ai/typesafe-client';
import { analyzeContext } from '@/lib/qualification/contextual';
import { screenConversation } from '@/lib/qualification/engine';

const quote = 'Se ampliarmos para as duas filiais, em quanto sai tudo junto?';
const text = 'Speaker 1: O piloto funcionou.\nSpeaker 2: ' + quote;
const reviewed = { evidencia: 0.9, vigente: 0.91, comprador: 0.92, solicitacao: 0.93 };
const unavailable = /Análise contextual indisponível/;
function choice(id: string, confidence = 0.95) {
  return { choice: id, confidence, probabilities: {} };
}

function provider(first: MixedAnswers = {}, second: MixedAnswers = {}) {
  return vi.fn<typeof ask>()
    .mockResolvedValueOnce({ success: true, answers: { negocio: 0.9, trecho: choice('L002'), ...first } })
    .mockResolvedValueOnce({ success: true, answers: { ...reviewed, ...second } });
}

describe('FR-12 · confirmação contextual antes do cadastro', () => {
  it('alcança uma fala sem alerta e separa a escolha de trecho da contestação', async () => {
    expect(screenConversation(text)).toBeUndefined();
    const query = provider();
    expect(await analyzeContext(text, query)).toEqual({ verdict: 'pedido', excerpt: quote, sampled: false });
    expect(query).toHaveBeenCalledTimes(2);
    const [[state, first], [review, second]] = query.mock.calls;
    expect(Object.keys(first)).toEqual(['negocio', 'trecho']);
    expect(Object.keys(first.trecho.criteria ?? {})).toEqual(['L001', 'L002', 'nenhum']);
    expect(state).toEqual({ amostra: false, falas: [
      { id: 'L001', autor: 'Speaker 1', texto: 'O piloto funcionou.' },
      { id: 'L002', autor: 'Speaker 2', texto: quote },
    ] });
    expect(review).toEqual({ ...state as object, em_exame: 'L002' });
    expect(Object.keys(second)).toEqual(Object.keys(reviewed));
  });

  it.each([
    ['comprador', 0.1, 'negociacao'],
    ['solicitacao', 0.69, 'negociacao'],
    ['evidencia', 0.69, 'inconclusivo'],
    ['vigente', 0.1, 'inconclusivo'],
    ['comprador', 0.7, 'pedido'],
  ])('exige evidência, vigência, pedido e autoria · %s %s', async (field, score, verdict) => {
    const result = await analyzeContext(text, provider({}, { [field]: score }));
    expect(result.verdict).toBe(verdict);
    expect('excerpt' in result).toBe(field !== 'evidencia');
    if (field === 'vigente') expect(result).toMatchObject({ reason: 'vigencia', excerpt: quote });
  });

  it('não atribui ao comprador a fala marcada como sendo do fornecedor', async () => {
    const offer = 'Consultoria: Vou te enviar os preços.';
    expect(await analyzeContext('Cliente: Certo.\n' + offer, provider()))
      .toEqual({ verdict: 'negociacao', excerpt: offer, sampled: false });
  });

  it.each([
    [0.05, 'nenhum', 0.9, 'sem_sinal'],
    [0.9, 'nenhum', 0.9, 'inconclusivo'],
    [0.05, 'nenhum', 0.3, 'inconclusivo'],
    [0.05, 'L002', 0.98, 'inconclusivo'],
    [0.95, 'L002', 0.2, 'inconclusivo'],
  ] as const)('interrompe na primeira leitura com %s e %s (%s)', async (negocio, id, conf, verdict) => {
    const query = provider({ negocio, trecho: choice(id, conf) });
    expect(await analyzeContext(text, query)).toEqual({ verdict, sampled: false });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each<MixedAnswers>([
    { negocio: Number.NaN }, { negocio: 2 }, { trecho: choice('inventado') },
    { trecho: choice('L002', -1) }, { trecho: choice('L002', Number.NaN) }, { trecho: 0.9 },
  ])('recusa respostas tipadas inconsistentes · %j', async bad => {
    const query = provider(bad);
    await expect(analyzeContext(text, query)).rejects.toThrow(unavailable);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([1.01, -0.01, Number.NaN, Infinity])('não aceita uma contestação inválida · %s', async score => {
    await expect(analyzeContext(text, provider({}, { solicitacao: score }))).rejects.toThrow(unavailable);
  });

  it('não revela mensagens do provedor e não repete chamadas com erro', async () => {
    const query = vi.fn<typeof ask>()
      .mockResolvedValueOnce({ success: true, answers: { negocio: 1, trecho: choice('L002') } })
      .mockRejectedValueOnce(new Error('resposta privada'));
    await expect(analyzeContext(text, query)).rejects.toThrow('Análise contextual indisponível.');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('preserva intervalos literais mas omite contatos explícitos no envio', async () => {
    const dialogue = 'Locutor 01: https://site.invalid/info contato@dominio.exemplo (11) 91234-5678\n' +
      'Locutor 2: Podem   enviar\tuma cotação?';
    const query = provider();
    const result = await analyzeContext(dialogue, query);
    expect(result).toMatchObject({ excerpt: 'Podem   enviar\tuma cotação?' });
    expect(JSON.stringify(query.mock.calls)).not.toMatch(/site\.invalid|dominio\.exemplo|91234/);
    expect(JSON.stringify(query.mock.calls)).toContain('Locutor 1');
  });

  it.each(['Não vamos prosseguir.', 'Retiro o pedido.', quote.replace('duas', 'duas   ')])(
    'impede citação revogada ou repetida · %s', async end => {
      const query = provider();
      expect(await analyzeContext(text + '\nSpeaker 2: ' + end, query)).toEqual({ verdict: 'inconclusivo', sampled: false });
      expect(query).toHaveBeenCalledTimes(1);
    });

  it('uma autoria verificada impede que uma oferta vire pedido mesmo com respostas positivas', async () => {
    const query = provider();
    const result = await analyzeContext(text, query, { sides: { 'Speaker 2': 'consultoria' } });
    expect(result.verdict).toBe('negociacao');
    expect(query.mock.calls[0][0]).toMatchObject({ falas: [{}, { lado: 'consultoria' }] });
  });

  it.each(['Não temos interesse em receber a proposta.', 'Cliente: Boa tarde!', 'Já fechamos com outro fornecedor.'])(
    'nem a escolha confiante supera uma recusa ou saudação · %s', async line => {
      const query = provider();
      expect((await analyzeContext('Speaker 1: Preciso da cotação.\n' + line, query)).verdict).toBe('inconclusivo');
      expect(query).toHaveBeenCalledTimes(1);
    });

  it('não transforma oferta própria em pedido do cliente', async () => {
    expect((await analyzeContext('Speaker 2: Certo.\nSpeaker 1: Posso enviar uma proposta amanhã?', provider())).verdict)
      .toBe('negociacao');
  });

  it('cancelar a análise antes da segunda leitura interrompe o custo', async () => {
    const controller = new AbortController();
    const query = vi.fn<typeof ask>().mockImplementation(async () => {
      controller.abort();
      return { success: true, answers: { negocio: 1, trecho: choice('L002') } };
    });
    await expect(analyzeContext(text, query, { signal: controller.signal })).rejects.toThrow(unavailable);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('preserva pedidos em uma oração depois de uma fala extensa', async () => {
    const line = 'Detalhamos o projeto, '.repeat(26) + 'na primeira reunião presencial com todas as pessoas, ' + quote;
    const query = provider();
    const result = await analyzeContext(line, query);
    expect(result.verdict).toBe('pedido');
    expect('excerpt' in result && result.excerpt.endsWith(quote) && line.includes(result.excerpt)).toBe(true);
    expect(query.mock.calls[0][0]).toMatchObject({ falas: [{ fragmento: true }, { fragmento: true }] });
  });

  it('contabiliza o tamanho das máscaras e preserva o teto do envio', async () => {
    const query = provider({ trecho: choice('nenhum'), negocio: 0 });
    const contacts = 'joão@exemplo.invalid www.exemplo.invalid/dados 3123-4567 912345678 12.345.678/0001-90';
    const lines = Array.from({ length: 49 }, (_, i) => 'Speaker 1: ' + i + ' ' + 'a@b.co '.repeat(34));
    await analyzeContext([contacts, ...lines].join('\n'), query);
    const { falas } = query.mock.calls[0][0] as { falas: { texto: string }[] };
    expect(falas.reduce((n, x) => n + x.texto.length, 0)).toBeLessThanOrEqual(12000);
    expect(falas[0].texto).toBe('[e-mail] [link] [número] [número] [documento]');
  });

  it('dispensa o provedor quando não há frase elegível', async () => {
    const query = provider();
    expect(await analyzeContext('a'.repeat(601), query)).toEqual({ verdict: 'inconclusivo', sampled: true });
    expect(query).not.toHaveBeenCalled();
  });

  it('preserva o índice original, o entorno e o limite da amostra em reuniões longas', async () => {
    const lines = Array.from({ length: 500 }, (_, i) => 'Speaker 1: ' + 'assunto '.repeat(30) + i + '.');
    const target = 'Podem enviar a proposta para o novo piloto?';
    lines[157] = 'Speaker 2: ' + target;
    const query = provider({ trecho: choice('L158') });
    expect(await analyzeContext(lines.join('\n'), query)).toEqual({ verdict: 'pedido', excerpt: target, sampled: true });
    const { falas } = query.mock.calls[0][0] as { falas: { id: string; texto: string }[] };
    expect(falas.length).toBeLessThanOrEqual(64);
    expect(falas.reduce((n, x) => n + x.texto.length, 0)).toBeLessThanOrEqual(12000);
    expect(falas.map(x => x.id)).toEqual(expect.arrayContaining(['L001', 'L157', 'L158', 'L159', 'L500']));
  });
});

it('exercita o contrato HTTP do TypeSafe sem rede nem texto inventado na resposta', async () => {
  const remote = vi.fn()
    .mockResolvedValueOnce(Response.json({ answers: {
      negocio: { type: 'noul', noul: 0.9 },
      trecho: { type: 'choice', choice: 'L002', confidence: 0.9 },
    } }))
    .mockResolvedValueOnce(Response.json({ answers: Object.fromEntries(
      Object.entries(reviewed).map(([key, noul]) => [key, { type: 'noul', noul }]),
    ) }));
  vi.stubGlobal('fetch', remote);
  vi.stubEnv('TYPESAFE_API_KEY', 'teste-sem-rede');
  try {
    const result = await analyzeContext(text);
    expect(result).toMatchObject({ verdict: 'pedido', excerpt: quote });
    expect(remote).toHaveBeenCalledTimes(2);
    const [first, second] = remote.mock.calls.map(call => JSON.parse(call[1].body));
    expect(first.questions.trecho.type).toBe('choice');
    expect(first.questions.negocio.type).toBe('noul');
    expect(second.state).toEqual({ ...first.state, em_exame: 'L002' });
    expect(second.questions.comprador.type).toBe('noul');
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
