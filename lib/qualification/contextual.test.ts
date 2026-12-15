import { describe, expect, it, vi } from 'vitest';
import type { ask, MixedAnswers } from '@/lib/ai/typesafe-client';
import { analyzeContext } from '@/lib/qualification/contextual';
import { screenConversation } from '@/lib/qualification/engine';

const quote = 'Se ampliarmos para as duas filiais, em quanto sai tudo junto?';
const text = 'Speaker 1: O piloto funcionou.\nSpeaker 2: ' + quote;
const reviewed = { venda: 0.95, evidencia: 0.9, vigente: 0.91, comprador: 0.92, solicitacao: 0.93 };
const unavailable = /Análise contextual indisponível/;
function choice(id: string, confidence = 0.95) {
  return { choice: id, confidence, probabilities: {} };
}

function votes(id: string, scores: MixedAnswers = {}) {
  return Object.fromEntries(Object.entries({ ...reviewed, ...scores }).map(([key, value]) => [id + '_' + key, value]));
}

function provider(first: MixedAnswers = {}, second: MixedAnswers = {}) {
  return vi.fn<typeof ask>()
    .mockResolvedValueOnce({ success: true, answers: { negocio: 0.9, trecho: choice('L002'), pedido: choice('nenhum'), ...first } })
    .mockImplementationOnce(async state => {
      const ids = (state as { em_exame: string[] }).em_exame;
      return { success: true, answers: Object.assign({}, ...ids.map(id => votes(id, second))) };
    });
}

function multiple(first: MixedAnswers, second: MixedAnswers) {
  return vi.fn<typeof ask>()
    .mockResolvedValueOnce({ success: true, answers: first })
    .mockResolvedValueOnce({ success: true, answers: second });
}

describe('FR-12 · confirmação contextual antes do cadastro', () => {
  it('alcança uma fala sem alerta e separa a escolha de trecho da contestação', async () => {
    expect(screenConversation(text)).toBeUndefined();
    const query = provider();
    expect(await analyzeContext(text, query)).toEqual({ verdict: 'pedido', excerpt: quote, sampled: false });
    expect(query).toHaveBeenCalledTimes(2);
    const [[state, first], [review, second]] = query.mock.calls;
    expect(Object.keys(first)).toEqual(['negocio', 'trecho', 'pedido']);
    expect(Object.keys(first.trecho.criteria ?? {})).toEqual(['L001', 'L002', 'nenhum']);
    expect(state).toEqual({ amostra: false, falas: [
      { id: 'L001', autor: 'Speaker 1', texto: 'O piloto funcionou.' },
      { id: 'L002', autor: 'Speaker 2', texto: quote },
    ] });
    expect(review).toEqual({ ...state as object, em_exame: ['L002'] });
    expect(Object.keys(second)).toEqual(Object.keys(votes('L002')));
  });

  it.each([
    ['comprador', 0.1, 'negociacao'],
    ['solicitacao', 0.69, 'negociacao'],
    ['evidencia', 0.23, 'pedido'],
    ['venda', 0.69, 'inconclusivo'],
    ['vigente', 0.1, 'inconclusivo'],
    ['comprador', 0.7, 'pedido'],
  ])('exige evidência, vigência, pedido e autoria · %s %s', async (field, score, verdict) => {
    const result = await analyzeContext(text, provider({}, { [field]: score }));
    expect(result.verdict).toBe(verdict);
    expect('excerpt' in result).toBe(field !== 'venda');
    if (field === 'vigente') expect(result).toMatchObject({ reason: 'vigencia', excerpt: quote });
  });

  it('confirma a primeira consulta do comprador apesar de notas gerais baixas', async () => {
    const query = provider({ negocio: 0.04, trecho: choice('nenhum'), pedido: choice('L002', 0.12) }, { evidencia: 0.23 });
    expect(await analyzeContext(text, query)).toEqual({ verdict: 'pedido', excerpt: quote, sampled: false });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('exige evidência específica para negociação quando não há solicitação confirmada', async () => {
    expect(await analyzeContext(text, provider({}, { evidencia: 0.69, solicitacao: 0.69 })))
      .toEqual({ verdict: 'inconclusivo', sampled: false });
    expect(await analyzeContext(text, provider({ negocio: 0.1, pedido: choice('L002') }, { comprador: 0.2 })))
      .toEqual({ verdict: 'inconclusivo', sampled: false });
  });

  it('a compra de equipamento pela consultoria não vira oportunidade nem com preço e solicitação', async () => {
    const input = 'Speaker 1: Somos fabricantes de equipamentos.\nSpeaker 2: Enviem uma cotação para nossa consultoria.';
    const query = provider({ pedido: choice('L002') }, { venda: 0.08 });
    expect(await analyzeContext(input, query)).toEqual({ verdict: 'inconclusivo', sampled: false });
    expect(query.mock.calls[1][1].L002_venda.instructions).toContain('consultoria');
  });

  it('revê a pista local e duas escolhas distintas em uma única chamada e prioriza o pedido confirmado', async () => {
    const initial = 'Podem enviar a proposta para o treinamento?';
    const input = 'Speaker 2: ' + initial + '\nSpeaker 1: Posso enviar uma proposta amanhã?\nSpeaker 2: ' + quote;
    const query = multiple({ negocio: 0.98, trecho: choice('L002'), pedido: choice('L003', 0.07) }, {
      ...votes('L001'), ...votes('L002', { comprador: 0.1 }), ...votes('L003', { venda: 0.1 }),
    });
    expect(await analyzeContext(input, query)).toEqual({ verdict: 'pedido', excerpt: initial, sampled: false });
    expect(query).toHaveBeenCalledTimes(2);
    const [[state], [review, questions]] = query.mock.calls;
    expect(review).toEqual({ ...state as object, em_exame: ['L001', 'L002', 'L003'] });
    expect(Object.keys(questions)).toHaveLength(15);
    for (const [key, q] of Object.entries(questions)) expect(q.instructions).toContain(key.split('_')[0]);
  });

  it('não combina comprador e solicitação de falas distintas', async () => {
    const query = multiple({ negocio: 0.9, trecho: choice('L001'), pedido: choice('L002') }, {
      ...votes('L001', { solicitacao: 0.1, evidencia: 0.1 }), ...votes('L002', { comprador: 0.1 }),
    });
    expect(await analyzeContext(text, query)).toEqual({ verdict: 'inconclusivo', sampled: false });
  });

  it('não aceita uma resposta parcial mesmo com um pedido confirmado na primeira fala', async () => {
    const query = multiple({ negocio: 0.9, trecho: choice('L002'), pedido: choice('L001') }, {
      ...votes('L001'), L002_venda: 0.98,
    });
    await expect(analyzeContext(text, query)).rejects.toThrow(unavailable);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('descarta a referência repetida sem perder uma segunda fala válida', async () => {
    const input = text + '\nSpeaker 1: O piloto funcionou.';
    const query = provider({ trecho: choice('L001'), pedido: choice('L002') });
    expect(await analyzeContext(input, query)).toMatchObject({ verdict: 'pedido', excerpt: quote });
    expect(query.mock.calls[1][0]).toMatchObject({ em_exame: ['L002'] });
  });

  it('protege o pedido local distante em reunião longa mesmo quando o provedor não escolhe fala', async () => {
    const lines = Array.from({ length: 370 }, (_, i) => 'Speaker 1: Vamos avaliar os preços do item ' + i + '?');
    const target = 'Podem enviar uma proposta para incluir a nova unidade?';
    lines[91] = 'Speaker 2: ' + target;
    const query = provider({ negocio: 0.05, pedido: choice('nenhum'), trecho: choice('nenhum') });
    expect(await analyzeContext(lines.join('\n'), query)).toEqual({ verdict: 'pedido', excerpt: target, sampled: true });
    expect(query.mock.calls[1][0]).toMatchObject({ em_exame: ['L092'] });
  });

  it('considera a retirada fora da amostra e aceita apenas o novo pedido posterior', async () => {
    const lines = Array.from({ length: 500 }, (_, i) => 'Speaker 1: Assunto ' + i + '.');
    lines[1] = 'Speaker 2: Podem enviar uma proposta para a primeira unidade?';
    lines[148] = 'Speaker 2: Retiro o pedido.';
    lines[499] = 'Speaker 2: ' + quote;
    const query = provider({ trecho: choice('L002'), pedido: choice('L500') });
    expect(await analyzeContext(lines.join('\n'), query)).toEqual({ verdict: 'pedido', excerpt: quote, sampled: true });
    const state = query.mock.calls[1][0] as { em_exame: string[]; falas: { id: string }[] };
    expect(state.falas.some(x => x.id === 'L149')).toBe(false);
    expect(state.em_exame).toEqual(['L500']);
  });

  it('não conclui ausência a partir de uma amostra parcial', async () => {
    const query = provider({ negocio: 0, trecho: choice('nenhum'), pedido: choice('nenhum') });
    expect(await analyzeContext('Speaker 1: Uma conversa extensa.\n'.repeat(100), query))
      .toEqual({ verdict: 'inconclusivo', sampled: true });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([[0.05, 0.98], [0.95, 0.2]])('revê uma fala comercial como pedido com notas %s e %s', async (negocio, confidence) => {
    const first = { negocio, trecho: choice('L002', confidence), pedido: choice('nenhum') };
    expect(await analyzeContext(text, provider(first))).toEqual({ verdict: 'pedido', sampled: false, excerpt: quote });
    expect(await analyzeContext(text, provider(first, { solicitacao: 0.1 }))).toEqual({ verdict: 'inconclusivo', sampled: false });
  });

  it('separa a identificação da consultoria de uma oferta dela', async () => {
    const input = 'Fornecedor: Vendemos os monitores em dois tamanhos.\nConsultoria: Pode mandar uma cotação dos monitores que quero comprar?';
    expect(await analyzeContext(input, provider({ pedido: choice('L002') }))).toEqual({ verdict: 'inconclusivo', sampled: false });
  });

  it('uma saudação não apaga a fala anterior específica do comprador', async () => {
    const query = provider();
    const input = 'Speaker 1: Preciso da cotação.\nCliente: Boa tarde!';
    expect(await analyzeContext(input, query)).toEqual({ verdict: 'pedido', sampled: false, excerpt: 'Preciso da cotação.' });
    expect(query.mock.calls[1][0]).toMatchObject({ em_exame: ['L001'] });
  });

  it('não deixa a segunda leitura promover uma solicitação citada pelo prestador', async () => {
    const input = 'Speaker 1: O cliente me disse ontem. Manda uma proposta pra gente.';
    const query = provider({ pedido: choice('L002') });
    expect(await analyzeContext(input, query)).toEqual({ verdict: 'inconclusivo', sampled: false });
  });

  it('protege a segunda candidata citada sem descartar o primeiro pedido legítimo', async () => {
    const original = 'Podem enviar uma proposta para o novo projeto?';
    const input = 'Speaker 2: ' + original + '\nSpeaker 1: A gerente perguntou ontem. Manda uma proposta pra gente.';
    const query = provider({ pedido: choice('L003'), trecho: choice('L003') });
    expect(await analyzeContext(input, query)).toEqual({ verdict: 'pedido', excerpt: original, sampled: false });
    expect(query.mock.calls[1][0]).toMatchObject({ em_exame: ['L001', 'L003'] });
  });

  it('não transfere a ressalva do trecho local para outro interlocutor', async () => {
    const input = 'Speaker 1: O diretor disse. Manda uma proposta pra gente.\nSpeaker 2: ' + quote;
    const query = provider({ negocio: 0.1, pedido: choice('L003'), trecho: choice('nenhum') });
    expect(await analyzeContext(input, query)).toEqual({ verdict: 'pedido', excerpt: quote, sampled: false });
  });

  it('confere o papel nas demais falas mesmo sem alerta lexical', async () => {
    const input = 'Speaker 1: Sou da consultoria.\nSpeaker 1: ' + quote;
    expect(screenConversation(input)).toBeUndefined();
    expect(await analyzeContext(input, provider())).toEqual({ verdict: 'inconclusivo', sampled: false });
  });

  it.each(['Segundo a gerente, “Podem enviar uma proposta?”', '"Podem enviar uma proposta?"'])(
    'mantém inconclusiva a solicitação citada por quem narra · %s', async line => {
      const input = 'Speaker 2: Vamos conferir o que foi dito.\nSpeaker 1: ' + line;
      expect(await analyzeContext(input, provider())).toEqual({ verdict: 'inconclusivo', sampled: false });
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
  ] as const)('interrompe na primeira leitura com %s e %s (%s)', async (negocio, id, conf, verdict) => {
    const query = provider({ negocio, trecho: choice(id, conf) });
    expect(await analyzeContext(text, query)).toEqual({ verdict, sampled: false });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each<MixedAnswers>([
    { pedido: choice('L999') }, { pedido: choice('L002', 1.2) }, { pedido: 0.2 },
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
      .mockResolvedValueOnce({ success: true, answers: { negocio: 1, trecho: choice('L002'), pedido: choice('L002') } })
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

  it('conflito entre o lado verificado e uma compra atribuída à consultoria suspende a classificação', async () => {
    const query = provider();
    const result = await analyzeContext(text, query, { sides: { 'Speaker 2': 'consultoria' } });
    expect(result.verdict).toBe('inconclusivo');
    expect(query.mock.calls[0][0]).toMatchObject({ falas: [{}, { lado: 'consultoria' }] });
  });

  it.each(['Não temos interesse em receber a proposta.', 'Cliente: Boa tarde!', 'Já fechamos com outro fornecedor.'])(
    'nem a escolha confiante supera uma recusa ou saudação · %s', async line => {
      const query = provider();
      expect((await analyzeContext('Speaker 1: Vamos conversar.\n' + line, query)).verdict).toBe('inconclusivo');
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
      return { success: true, answers: { negocio: 1, trecho: choice('L002'), pedido: choice('L002') } };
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
      pedido: { type: 'choice', choice: 'L002', confidence: 0.2 },
    } }))
    .mockResolvedValueOnce(Response.json({ answers: Object.fromEntries(
      Object.entries(votes('L002')).map(([key, noul]) => [key, { type: 'noul', noul }]),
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
    expect(second.state).toEqual({ ...first.state, em_exame: ['L002'] });
    expect(second.questions.L002_comprador.type).toBe('noul');
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
