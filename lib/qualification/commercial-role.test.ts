import { afterEach, describe, expect, it, vi } from 'vitest';
import { screeningSides, SPEAKER_SIDES_VERSION } from '@/lib/conversations/speaker-sides-store';
import { assessCommercialRole } from '@/lib/qualification/commercial-role';
import { screenConversation } from '@/lib/qualification/engine';
import { reviewCommercialRole } from '@/lib/qualification/role-review';

const question = 'Podem enviar uma proposta para o novo projeto?';
const evidence = (text: string, sides: Parameters<typeof assessCommercialRole>[2] = {}) => {
  const cue = screenConversation(text);
  expect(cue).toBeDefined();
  const result = assessCommercialRole(text, cue!, sides);
  expect(screenConversation(text)).toEqual(cue);
  return result;
};

describe('FR-12 · autoria local, separada da classificação de intenção', () => {
  it('não usa o próprio pedido como prova de quem o emitiu', () => {
    for (const line of [question, 'Solicitamos uma proposta.', 'Speaker 1: ' + question, 'Locutor 2: ' + question]) {
      expect(evidence(line)).toEqual({ author: 'indeterminado', basis: 'ausente' });
    }
  });

  it('preserva identificação explícita na frase anterior da mesma linha', () => {
    expect(evidence('Cliente: Obrigado. ' + question)).toEqual({ author: 'cliente', basis: 'rotulo' });
    expect(evidence('Consultoria: Preciso da proposta para montar a nossa oferta.'))
      .toMatchObject({ author: 'consultoria', warning: 'insumo' });
    expect(evidence('Locutor 01: Consultoria: ' + question))
      .toMatchObject({ author: 'consultoria', warning: 'compra' });
  });

  it('não transfere o papel para uma linha sem identificação', () => {
    expect(evidence('Cliente: Vamos conversar.\n' + question).author).toBe('indeterminado');
    expect(evidence('Speaker 1: Cliente: Estou aqui.\nLocutor 1: ' + question).author).toBe('indeterminado');
  });

  it('separa rótulo, registro da mesma revisão e conflito entre fontes', () => {
    expect(evidence('speaker 002: ' + question, { 'Speaker 2': 'cliente' }))
      .toEqual({ author: 'cliente', basis: 'registro' });
    expect(evidence('Speaker 02: Cliente: ' + question, { 'Speaker 2': 'consultoria' }))
      .toEqual({ author: 'indeterminado', basis: 'conflito' });
  });

  it.each([0, -1, 0.399, Number.NaN, Infinity, 1.1])('ignora classificação com confiança inválida ou insuficiente %s', confidence => {
    expect(screeningSides({ v: SPEAKER_SIDES_VERSION, sides: [{ label: 'Speaker 1', side: 'cliente', confidence }] }))
      .toEqual({ 'Speaker 1': 'indeterminado' });
  });

  it('não aceita versão antiga ou registros contraditórios da mesma pessoa', () => {
    const side = { label: 'Speaker 1', side: 'cliente', confidence: 0.8 };
    expect(screeningSides({ v: 0, sides: [side] })).toEqual({});
    expect(screeningSides({ v: SPEAKER_SIDES_VERSION, sides: [side, { ...side, label: 'speaker 01', side: 'consultoria' }, side] }))
      .toEqual({ 'Speaker 1': 'indeterminado' });
  });

  it('exige dois tipos de evidência em turnos distintos do mesmo autor', () => {
    const one = 'Speaker 9: Aqui na nossa fábrica.\n';
    const two = 'Speaker 09: Temos vinte colaboradores.\n';
    const cue = 'Speaker 9: ' + question;
    expect(evidence(one + two + cue)).toEqual({ author: 'cliente', basis: 'falas' });
    expect(evidence(one + one + cue).author).toBe('indeterminado');
    const repeated = 'Speaker 9: Aqui na nossa fábrica temos vinte funcionários.\n';
    expect(evidence(repeated + repeated + cue).author).toBe('indeterminado');
    expect(evidence(one + 'Speaker 9: Temos vinte funcionários, podem enviar uma proposta?').author)
      .toBe('indeterminado');
    expect(evidence(one + two.replace('09', '10') + cue).author).toBe('indeterminado');
    expect(evidence(one + two + cue, { 'Speaker 9': 'consultoria' }).basis).toBe('conflito');
    expect(evidence('Speaker 1: Nossa metodologia é própria.\nSpeaker 1: Ministramos treinamentos.\nSpeaker 1: ' + question))
      .toMatchObject({ author: 'consultoria', basis: 'falas', warning: 'compra' });
  });

  it('não confunde a consultoria comprando com a venda dos seus serviços', () => {
    const lines = ['Aqui na consultoria precisamos comprar equipamentos.', 'Temos trinta funcionários.',
      'Nossa diretoria vai aprovar a compra dos computadores.', 'Manda uma proposta pra mim.'];
    expect(evidence(lines.map(s => 'Speaker 1: ' + s).join('\n'))).toMatchObject({ author: 'consultoria', warning: 'compra' });
    expect(evidence(['Somos da consultoria e estamos comprando monitores.', ...lines.slice(1)]
      .map(s => 'Speaker 1: ' + s).join('\n'))).toMatchObject({ author: 'consultoria', warning: 'compra' });
    expect(evidence('Cliente: Preciso de uma proposta a mais para comparar com a da nossa consultoria atual.'))
      .not.toHaveProperty('warning');
  });

  it('um relato não é prova do lado nem do pedido de quem o repete', () => {
    const lines = ['O cliente disse. Aqui na nossa empresa precisamos contratar.', 'Ele falou. Temos muitos funcionários.',
      'O diretor falou o seguinte.', 'Manda uma proposta pra gente.'];
    expect(evidence(lines.map(s => 'Speaker 1: ' + s).join('\n\n')))
      .toMatchObject({ author: 'indeterminado', warning: 'relato' });
    expect(evidence('Speaker 1: O gestor repetiu para o fornecedor: “Podem enviar uma cotação para a obra?”'))
      .toMatchObject({ warning: 'relato' });
  });

  it('sinaliza oferta, execução e fechamento sem apagar o trecho', () => {
    expect(evidence('Consultoria: Vou te enviar uma proposta.').warning).toBe('oferta');
    expect(evidence('Cliente: Precisamos da proposta para emitir a nota fiscal.').warning).toBe('execucao');
    expect(evidence(question + '\nJá assinamos o contrato com vocês.').warning).toBe('encerrada');
    expect(evidence(question + '\nNão sei se já assinamos alguma coisa.').warning).toBeUndefined();
  });
});

const neutral = 'Retomamos as informações da última conversa. '.repeat(4);
const dialogue = 'Speaker 1: ' + neutral + question + '\nSpeaker 2: ' + neutral;
function setup(scores: number[], confidence: number[] = []) {
  vi.stubEnv('TYPESAFE_API_KEY', 'apenas-teste');
  const remote = vi.fn().mockResolvedValue(Response.json({ answers: Object.fromEntries(scores.map((score, i) => [
    'falante_' + i, { type: 'score', score, confidence: confidence[i] ?? 0.8 },
  ])) }));
  vi.stubGlobal('fetch', remote);
  return remote;
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('conferência especializada de autoria', () => {
  it('separa indício de cliente e autoria bilateral, sem nova chamada ou mutação', async () => {
    const remote = setup([0.15, 1.57], [0.79, 0.36]);
    const sides = Object.freeze({});
    const result = await reviewCommercialRole(dialogue, sides);
    expect(result).toEqual({
      consulted: true, role: { author: 'indeterminado', basis: 'ausente' },
      missing: 'outro_lado', partialAuthor: 'cliente',
    });
    expect(remote).toHaveBeenCalledTimes(1);
    expect(screenConversation(dialogue)?.cue).toBe('pedido');
    expect(sides).toEqual({});
  });

  it('identifica o autor da menção no meio do diálogo sem inferir pedido ou lado por posição', async () => {
    setup([1, 0.29, 1], [0.9, 0.55, 0.93]);
    const text = ['Locutor 1: ' + neutral, 'Locutor 02: ' + neutral + 'Recebemos a proposta comercial.',
      'Locutor 3: ' + neutral].join('\n');
    expect(screenConversation(text)?.cue).toBe('mencao');
    expect(await reviewCommercialRole(text, {})).toMatchObject({
      partialAuthor: 'cliente', missing: 'outro_lado', role: { author: 'indeterminado' },
    });
  });

  it.each([[question, 'compra'], ['Vou te enviar uma proposta.', 'oferta']])(
    'mantém a ressalva da consultoria na identificação parcial de %s', async (line, warning) => {
      setup([1.89, 0.81], [0.84, 0.13]);
      expect(await reviewCommercialRole(dialogue.replace(question, line), {})).toMatchObject({
        partialAuthor: 'consultoria', role: { author: 'indeterminado', warning },
      });
    });

  it.each([
    [0, 0, 0.95, 0.85], [1, 2, 0.99, 1], [0, 1, 0.399, 0.8], [0.5, 1, 0.99, 1],
    [0, 2.01, 1, 0.99], [0, 1, 1, 1.01], [0, 1, 1, -0.2], [0, 1, 1, 0],
  ])('uma resposta insuficiente não basta para sugerir comprador · %s %s %s %s', async (a, b, ca, cb) => {
    setup([a, b], [ca, cb]);
    const result = await reviewCommercialRole(dialogue, {});
    expect(result?.partialAuthor).toBeUndefined();
    expect(result?.role.author).toBe('indeterminado');
  });

  it('respeita o limite de confiança do autor e exige um interlocutor realmente incerto', async () => {
    setup([0.49, 1], [0.4, 0.9]);
    expect((await reviewCommercialRole(dialogue, {}))?.partialAuthor).toBe('cliente');
    setup([0, 1]);
    expect((await reviewCommercialRole(dialogue, { 'Speaker 2': 'cliente' }))?.partialAuthor).toBeUndefined();
    setup([0, 2, 1]);
    const more = dialogue + '\nSpeaker 3: ' + neutral;
    expect((await reviewCommercialRole(more, { 'Speaker 2': 'cliente' }))?.partialAuthor).toBeUndefined();
    setup([0, 1, 2]);
    expect(await reviewCommercialRole(more, {})).toEqual({
      consulted: true, role: { author: 'cliente', basis: 'classificador' },
    });
  });

  it.each([1, 2])('usa frases independentes anteriores para vetar conflito, inclusive na mesma linha · %s', async other => {
    setup([0, other]);
    const text = 'Speaker 1: Nossa metodologia organiza o trabalho.\n' +
      dialogue.replace(question, 'Ministramos treinamentos. ' + question);
    expect(await reviewCommercialRole(text, {})).toEqual({
      consulted: true, role: { author: 'indeterminado', basis: 'conflito' },
    });
  });

  it.each(['A gerente perguntou ontem.', 'O comprador respondeu ontem.', 'Estou lendo a mensagem do cliente.'])(
    'não classifica o narrador como comprador ao reproduzir uma fala · %s', async intro => {
      const remote = setup([0, 2]);
      const result = await reviewCommercialRole(dialogue.replace(question, intro + ' ' + question), {});
      expect(result).toMatchObject({ consulted: false, role: { author: 'indeterminado', warning: 'relato' } });
      expect(remote).not.toHaveBeenCalled();
    });

  it.each(['“Podem enviar uma proposta?”', 'Segundo a gerente, "Podem enviar uma proposta?"',
    'Os clientes pediram. Podem enviar uma proposta?'])('não promove citações como %s', async line => {
    const remote = setup([0, 1]);
    const result = await reviewCommercialRole(dialogue.replace(question, line), {});
    expect(result).toEqual({
      consulted: false, role: { author: 'indeterminado', basis: 'ausente', warning: 'relato' },
    });
    expect(remote).not.toHaveBeenCalled();
  });

  it('mantém um pedido próprio que menciona o nome do curso entre aspas', async () => {
    setup([0, 1]);
    const input = dialogue.replace(question, 'Podem enviar uma proposta para o curso “Gestão de Obras”?');
    expect((await reviewCommercialRole(input, {}))?.partialAuthor).toBe('cliente');
  });

  it.each(['Bom dia. Somos da consultoria e compramos material de apoio.', 'Fornecedor: Bom dia.'])(
    'preserva o papel do prestador mesmo em uma compra própria · %s', async introduction => {
      const remote = setup([0, 1]);
      const result = await reviewCommercialRole(dialogue.replace(neutral, introduction + ' ' + neutral), {});
      expect(result).toMatchObject({ consulted: false, role: { author: 'consultoria', warning: 'compra' } });
      expect(remote).not.toHaveBeenCalled();
    });

  it.each(['Precisamos da proposta para emitir a nota fiscal.', 'Preciso da proposta para montar a nossa oferta.',
    question + ' Já assinamos o contrato com vocês.', 'Vou te enviar uma proposta.'])(
    'não sugere comprador com ressalva comercial em %s', async line => {
      setup([0, 1]);
      const result = await reviewCommercialRole(dialogue.replace(question, line), {});
      expect(result?.role.warning).toBeDefined();
      expect(result?.partialAuthor).toBeUndefined();
    });

  it('usa uma única chamada mascarada e exige evidência dos dois lados', async () => {
    const remote = setup([0, 2]);
    const input = dialogue + ' Fale pelo contato@teste.exemplo ou (11) 91234-5678.';
    const result = await reviewCommercialRole(input, {});
    expect(result).toEqual({ consulted: true, role: { author: 'cliente', basis: 'classificador' } });
    expect(remote).toHaveBeenCalledTimes(1);
    const body = JSON.parse(remote.mock.calls[0][1].body);
    expect(Object.keys(body.questions)).toEqual(['falante_0', 'falante_1']);
    expect(JSON.stringify(body)).not.toMatch(/contato@|91234|Speaker 1|negocio|em_exame/);
  });

  it('não implica pedido de venda quando quem fala presta o serviço', async () => {
    setup([2, 0]);
    expect(await reviewCommercialRole(dialogue, {})).toMatchObject({
      consulted: true, role: { author: 'consultoria', warning: 'compra' },
    });
  });

  it.each([[0, 0], [1, 2], [0, 1], [-0.1, 2], [0, 2.01]])('evita atribuição insuficiente · %s %s', async (a, b) => {
    setup([a, b]);
    expect((await reviewCommercialRole(dialogue, {}))?.role.author).toBe('indeterminado');
  });

  it('não usa um interlocutor em conflito como prova do lado oposto', async () => {
    setup([0, 2]);
    expect((await reviewCommercialRole(dialogue, { 'Speaker 2': 'cliente' }))?.role.author).toBe('indeterminado');
    setup([0, 2]);
    expect((await reviewCommercialRole(dialogue.replace('Speaker 2: ', 'Speaker 2: Cliente: '), {}))?.role.author)
      .toBe('indeterminado');
  });

  it('distingue a falta de evidência do autor da falta de uma contraparte', async () => {
    setup([1, 2]);
    expect(await reviewCommercialRole(dialogue, {})).toMatchObject({
      consulted: true, missing: 'autor', role: { author: 'indeterminado' },
    });
    setup([0, 1]);
    expect(await reviewCommercialRole(dialogue, {})).toMatchObject({
      consulted: true, missing: 'outro_lado', role: { author: 'indeterminado' },
    });
  });

  it('evita enviar dados sem pista, autoria possível ou necessidade e respeita cancelamento', async () => {
    const remote = setup([]);
    expect(await reviewCommercialRole(neutral, {})).toBeNull();
    expect((await reviewCommercialRole('Cliente: ' + question, {}))?.consulted).toBe(false);
    expect((await reviewCommercialRole('Speaker 1: ' + question, {}))?.consulted).toBe(false);
    expect((await reviewCommercialRole(dialogue, { 'Speaker 1': 'indeterminado' }))?.consulted).toBe(false);
    expect((await reviewCommercialRole(dialogue, { 'Speaker 1': 'cliente' }))?.consulted).toBe(false);
    await expect(reviewCommercialRole(dialogue, {}, AbortSignal.abort())).rejects.toThrow();
    expect(remote).not.toHaveBeenCalled();
  });
});
