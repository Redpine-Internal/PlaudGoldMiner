import { describe, expect, it } from 'vitest';
import { composeQualification as compose, screenConversation, type QualificationInput } from '@/lib/qualification/engine';

const G2 = 'Como vocês controlam as perdas na linha?';
const A1 = 'Temos dificuldade com falhas na linha.';
const A2 = 'Perdemos duas horas por lote.';
const B1 = 'O prazo da diretoria termina em março.';
const B3 = 'Se atrasarmos, perdemos o contrato.';
const C1 = 'Queremos resolver o problema.';
const C2 = 'Podem nos encaminhar uma proposta?';
const G1 = 'Só precisamos de um laudo pontual.';
const B2 = 'O prazo segue o edital público do município.';
const C3 = 'Qual é o preço do laudo?';
const C4 = 'Combinamos uma reunião com a diretoria na quarta-feira.';
const C5 = 'Como funciona a contratação?';
const D1 = 'Eu tenho a decisão final sobre a contratação.';
const E3 = 'Vamos retomar isso depois, sem data marcada.';
const input: QualificationInput = {
  title: 'Perdas', pain: A1, sides: { 'Speaker 1': 'consultoria', 'Speaker 2': 'cliente' },
  transcription: 'Speaker 1: ' + G2 + '\n\nSpeaker 2: ' + [A1, A2, B1, B2, B3, C1, C2, C3, C4, C5, D1, E3, G1].join(' '),
};

function composeQualification(data: QualificationInput, facts: Partial<Record<string, string>>) {
  return compose(data, { ...facts, G2_other: facts.A1 ?? A1 });
}

describe('composição de FR-12', () => {
  it('reconhece diálogo e mantém os papéis específicos dos rótulos em português', () => {
    const data = { ...input, transcription: input.transcription.replaceAll('Speaker', 'Locutor') };
    expect(composeQualification(data, { G2, A1, C1 }).intent).toBe(false);
    data.sides = { 'Locutor 1': 'consultoria', 'Locutor 2': 'cliente' };
    expect(composeQualification(data, { G2, A1, C1 })).toMatchObject({
      attribution: 'marcado', intent: true, answers: { G2, A1, C1 },
    });
    data.transcription += '\nLocutor 3: ' + 'Contexto não atribuído. '.repeat(60);
    expect(compose(data, { C2 }, C2)).toMatchObject({
      attribution: 'ausente', intent: false, requestLinked: false, answers: { C2 },
    });
  });

  it('não cria diálogo entre variantes do rótulo de um único falante', () => {
    const data = { ...input, sides: { 'Locutor 2': 'cliente' as const },
      transcription: 'locutor  02: ' + G2 + '\nLocutor 2: ' + A1 + ' ' + C1 };
    expect(composeQualification(data, { G2, A1, C1 })).toMatchObject({
      attribution: 'marcado', intent: false, category: 'exposicao',
    });
  });

  it('aplica G2 e A1 antes das combinações de dor e intenção', () => {
    expect(composeQualification(input, { A1, C1 }).category).toBe('exposicao');
    expect(composeQualification(input, { G2, C1, B1, B3 }).category).toBe('mencao');
    expect(composeQualification(input, { G2, A1 }).category).toBe('dor');
  });

  it('exige prazo e consequência, sem usar origem, preço ou risco para promover', () => {
    const base = { G2, A1, A2, C3, C5, E3, D1 };
    for (const extra of [{ B1 }, { B3 }, { B1, B2 }, { B2, B3 }]) {
      expect(composeQualification(input, { ...base, ...extra })).toMatchObject({
        category: 'dor_profunda', trigger: false, intent: false,
      });
    }
    expect(composeQualification(input, { ...base, B1, B3 })).toMatchObject({
      category: 'dor_profunda_com_gatilho', trigger: true, intent: false, modality: 'consultivo',
    });
  });

  it('separa urgência de ação e exige o vínculo do pedido com a dor', () => {
    expect(composeQualification(input, { G2, G1, A1, B1, B3 })).toMatchObject({
      category: 'dor', modality: 'pontual', trigger: true, intent: false,
    });
    const facts = { G2, G2_other: A1, A1, C2 };
    expect(compose(input, facts)).toMatchObject({ requestLinked: false, intent: false, answers: { C2 } });
    expect(compose(input, facts, C2)).toMatchObject({ requestLinked: true, intent: true });
    for (const extra of [{ C1 }, { C4 }]) {
      expect(composeQualification(input, { A1, G2, ...extra }).category).toBe('intencao');
    }
  });

  it('descarta fala de outro lado, paráfrase, subtrecho, duplicata, pergunta e negação', () => {
    const denied = 'Não queremos resolver o problema.';
    const noPain = 'Não temos problema com isso.';
    const transcription = input.transcription + ' ' + [A2, denied, noPain].join(' ');
    const check = (answers: Record<string, string>) =>
      expect(composeQualification({ ...input, transcription }, answers).answers).toEqual({});
    check({ A1: G2, A2, A3: 'Perdemos 2 horas.', C1: 'queremos resolver o problema.', C2: G2 });
    check({ A1: noPain, C1: denied, A4: C2, inventada: A1 });
  });

  it('requer trechos literais distintos dos dois lados para confirmar diálogo', () => {
    for (const other of [undefined, G2, 'fala inventada']) {
      expect(compose(input, { G2, G2_other: other }).category).toBe('exposicao');
    }
  });

  it('não converte recusa de agendamento nem conversa sem diálogo em intenção', () => {
    const refusal = 'Não queremos marcar nenhuma reunião com a direção na quarta-feira.';
    const data = { ...input, transcription: input.transcription + ' ' + refusal };
    expect(composeQualification(data, { G2, A1, C4: refusal }).intent).toBe(false);
    expect(composeQualification(input, { A1, C1 }).intent).toBe(false);
    expect(composeQualification({ ...input, sides: {} }, { C4 }).intent).toBe(false);
  });

  it('separa participação de autoria e exige cliente identificado para a dor', () => {
    const question = 'Quais controles vocês usam?';
    const data = { ...input, sides: { 'Speaker 2': 'cliente' as const },
      transcription: 'Speaker 1: ' + question + '\nSpeaker 2: ' + A1.repeat(5) + ' ' + C1 };
    const response = A1.repeat(5);
    const facts = { G2: question, G2_other: response, A1: response, C1 };
    expect(compose(data, facts)).toMatchObject({ category: 'intencao', attribution: 'marcado' });
    expect(compose(data, { ...facts, A1: question }).answers.A1).toBeUndefined();
    const single = { ...data, transcription: data.transcription.replace('Speaker 1:', 'Speaker 2:') };
    expect(compose(single, facts).answers.G2).toBeUndefined();
    const sameSide = { ...data, sides: { ...data.sides, 'Speaker 1': 'cliente' as const } };
    expect(compose(sameSide, facts).answers.G2).toBeUndefined();
  });

  it('mantém a negociação de escopo incerto sem promover a hipótese de dor', () => {
    for (const line of ['Estamos comparando outros prestadores.', 'Eu te envio a proposta na sexta.']) {
      const data = { ...input, transcription: 'Speaker 1: ' + line + '\nSpeaker 2: Obrigado.' };
      const result = compose(data, {});
      expect(result.proposalSpan).toBeDefined();
      expect(data.transcription.slice(...result.proposalSpan!)).toBe(line);
      expect(result.intent).toBe(false);
      expect(result.answers).toEqual({});
    }
    for (const line of ['Não vamos mandar proposta.', 'A proposta comercial foi cancelada.',
      'Vou mandar proposta.\nSpeaker 2: Vou mandar proposta.']) {
      expect(compose({ ...input, transcription: 'Speaker 1: ' + line }, {}).proposalSpan).toBeUndefined();
    }
  });

  it('não soma ao negócio pedidos fora do escopo, negados ou sem definição', () => {
    for (const line of ['A proposta comercial foi rejeitada.', 'Reunião cancelada com a gestão na sexta.',
      'Mandem uma proposta, mas o escopo está indefinido.', 'Pode enviar uma proposta para outro projeto de jardinagem?']) {
      const result = composeQualification({ ...input, transcription: input.transcription + ' ' + line },
        { A1, G2, C1: line, C2: line, C4: line });
      expect(result.category).toBe('dor');
      expect(result.intent).toBe(false);
      expect(result.answers.C2).toBeUndefined();
    }
  });

  it('recupera um pedido de escopo ou orçamento mesmo sem C2 confirmado', () => {
    for (const line of ['Podem encaminhar o escopo?', 'Preciso de orçamento.']) {
      const result = compose({ ...input, transcription: 'Speaker 2: ' + line }, {});
      expect(result.proposalSpan).toBeDefined();
      expect(result.answers.C2).toBeUndefined();
      expect(result.intent).toBe(false);
    }
  });

  it('não aceita uma exposição nem uma confirmação breve como diálogo', () => {
    for (const reply of ['', '\nSpeaker 2: Sim.']) {
      const transcription = 'Speaker 1: ' + G2 + reply;
      const result = composeQualification({ ...input, transcription }, { G2 });
      expect(result.category).toBe('exposicao');
      expect(result.answers).toEqual({});
    }
  });

  it('mesmo com fala não atribuída, preserva apenas os fatos permitidos', () => {
    const answers = { G2, A1, A2, A3: A2, B1, B2, B3, C1, C2, C3, C4, C5, D1, E3, G1 };
    const result = composeQualification({ ...input, sides: {} }, answers);
    expect(result.answers).toEqual({ A2, A3: A2, B1, B2, B3, E3 });
    expect(result.category).toBe('sem_atribuicao');
  });

  it('não infere sobre marcações não resolvidas nem com mais de 30% de fala incerta', () => {
    const all = { G2, A1, A2, B1, B3, C1, G1 };
    for (const changed of [{ sides: {} }, { transcription: input.transcription + '\nSpeaker 3: ' + 'fala '.repeat(200) }]) {
      expect(composeQualification({ ...input, ...changed }, all)).toMatchObject({
        category: 'sem_atribuicao', attribution: 'ausente', answers: { A2, B1, B3 },
      });
      expect(composeQualification({ ...input, ...changed }, all).answers).toEqual({ A2, B1, B3 });
    }
  });

  it('infere só com papéis decidíveis e desativa A5 e D1', () => {
    const client = 'Aqui na nossa empresa temos falhas na linha.';
    const consultant = 'Nossa consultoria avalia a operação.';
    const transcription = consultant + '\n' + client + '\n' + C1;
    const answers = { G2: consultant, A1: client, A5: client, D1: client, C1 };
    const result = composeQualification({ ...input, transcription }, answers);
    expect(result.attribution).toBe('inferido');
    expect(result.answers).toEqual({ G2: consultant, G2_other: client, A1: client });
    expect(composeQualification({ ...input, transcription: G2 + '\n' + A1 }, { G2, A1 }).attribution).toBe('ausente');
  });
});

describe('contraprovas de negociação', () => {
  const caseWith = (text: string) => ({
    ...input, transcription: `Speaker 1: ${G2}\nSpeaker 2: ${A1} ${text}`,
  });
  const facts = { G2, G2_other: A1, A1 };

  it.each(['Não temos orçamento interno, por isso preciso que nos mandem uma proposta formal.',
    'Podem encaminhar uma proposta?', 'Precisamos de uma proposta.',
    'Vocês poderiam nos passar um orçamento para treinar a equipe?',
    'Envie uma cotação do curso, pois ainda não definimos a data.',
    'É possível cotar o curso para vinte pessoas?', 'Mandem a proposta.', 'Solicito cotação.'])(
    'preserva o pedido literal mesmo sem previsão de C2 · %s', text => {
      const data = caseWith(text);
      const result = compose(data, facts);
      expect(data.transcription.slice(...result.proposalSpan!)).toBe(text);
      expect(result.intent).toBe(false);
      expect(compose(data, { ...facts, C2: text }, text).intent).toBe(true);
    });

  it.each(['Não mandem a proposta.', 'Se o conselho aprovar, pediremos uma proposta.',
    'Já enviamos a proposta para o nosso cliente.', 'Vocês receberam a proposta da concorrência?',
    'Como exemplo, podem enviar a proposta?', 'Não precisamos de orçamento.'])(
    'rejeita um falso pedido mesmo diante de julgamento positivo · %s', text => {
      const result = compose(caseWith(text), { ...facts, C2: text }, text);
      expect(result.answers.C2).toBeUndefined();
      expect(result.proposalSpan).toBeUndefined();
      expect(result.intent).toBe(false);
    });

  it('preserva a pista de outro tema sem transferir a intenção', () => {
    const request = 'Podem mandar proposta de jardinagem?';
    const result = compose(caseWith(request), { ...facts, C2: request }, C2);
    expect(result).toMatchObject({ intent: false, requestLinked: false, answers: { C2: request } });
  });

  it('respeita desistência e permite um novo pedido posterior', () => {
    const text = C2 + ' Não vamos seguir, obrigado.';
    const result = compose(caseWith(text), { ...facts, C2 }, C2);
    expect(result.intent).toBe(false);
    expect(result.answers.C2).toBeUndefined();
    expect(result.proposalSpan).toBeUndefined();
    const next = 'Podem mandar outro orçamento?';
    const reopened = caseWith(text + ' ' + next);
    expect(compose(reopened, { ...facts, C2: next }, next).intent).toBe(true);
  });

  it.each(['Não queremos mais a proposta.', 'Pode desconsiderar o pedido anterior.', 'Não precisa enviar a proposta.',
    'Não queremos a proposta.', 'Não quero mais a proposta.', 'Cancela a proposta.', 'Desistimos.'])(
    'remove um pedido retirado · %s', cancel => {
      const result = compose(caseWith(C2 + ' ' + cancel), { ...facts, C2 }, C2);
      expect(result.intent).toBe(false);
      expect(result.proposalSpan).toBeUndefined();
    });

  it('o cancelamento de uma reunião não retira a proposta', () => {
    const result = compose(caseWith(C2 + ' Cancelamos a reunião sobre a folha salarial.'), { ...facts, C2 }, C2);
    expect(result.intent).toBe(true);
    expect(compose(caseWith(C2 + ' Não precisamos mais de café.'), { ...facts, C2 }, C2).intent).toBe(true);
  });

  it('não reutiliza um pedido sem vínculo como outro tipo de ação', () => {
    const text = 'Mandem uma proposta para o jardim.';
    const result = compose(caseWith(text), { ...facts, C1: text, C2: text, C4: text });
    expect(result.answers).toEqual({ ...facts, C2: text });
    expect(result.intent).toBe(false);
  });

  it.each(['Precisamos revisar a proposta recebida ontem.', 'Gostaria de entender o escopo do nosso contrato atual.'])(
    'não registra novo pedido por revisão ou esclarecimento · %s', text => {
      const result = compose(caseWith(text), { ...facts, C2: text }, text);
      expect(result.answers.C2).toBeUndefined();
      expect(result.intent).toBe(false);
    });

  it('ancora o pedido fragmentado sem atravessar um turno ou uma negativa', () => {
    const object = 'A cotação que vocês vão enviar...';
    const action = 'Quero que vocês preparem dois itens separados.';
    const result = (separator: string) => compose(caseWith(object + separator + action), { ...facts, C2: action });
    expect(result(' ').answers.C2).toBe(object + ' ' + action);
    expect(result(' Não tenho interesse. ').answers.C2).toBeUndefined();
    expect(result('\nSpeaker 1: Outra demanda.\nSpeaker 2: ').answers.C2).toBeUndefined();
  });

  it('sinaliza renegociação sem criar pedido ou exigir uma oportunidade minerada', () => {
    const line = 'Precisamos rever os ajustes na precificação para o novo programa.';
    const text = 'Speaker 1: ' + line;
    const cue = screenConversation(text);
    expect(cue?.cue).toBe('mencao');
    expect(text.slice(...cue!.span)).toBe(line);
    expect(screenConversation('Devemos preparar o orçamento anual.')).toBeUndefined();
    expect(screenConversation('Envie a proposta. Não vamos prosseguir.')).toBeUndefined();
  });

  it('preserva pedido do cliente com objeto na frase seguinte mesmo com cobertura insuficiente', () => {
    const action = 'Preciso que você faça...';
    const object = 'O orçamento que você vai me fazer é para o curso.';
    const check = (end: string, start = action) => compose({
      ...input, transcription: 'Speaker 3: ' + 'Fala sem papel. '.repeat(30) +
        '\nSpeaker 2: ' + start + ' ' + end,
    }, { ...facts, C2: start }, start);
    expect(check(object)).toMatchObject({
      category: 'sem_atribuicao', attribution: 'ausente', intent: false, requestLinked: false,
      answers: { C2: action + ' ' + object },
    });
    for (const end of ['O orçamento interno já foi aprovado.', 'O orçamento interno que você vai me fazer é para o curso.', 'O orçamento que você vai me fazer pode cancelar.',
      'O orçamento que você vai me fazer é para outro projeto.', '\nSpeaker 1: ' + object]) {
      expect(check(end).answers.C2).toBeUndefined();
    }
    expect(check(object, 'Preciso que você faça uma lista.').answers.C2).toBeUndefined();
  });

  it('não recupera pedidos sem um papel local verificado em uma exposição', () => {
    const line = 'Solicitamos uma proposta para o curso.';
    const data = { ...input, transcription: line, sides: {} };
    expect(compose(data, { C2: line }).answers.C2).toBeUndefined();
    expect(compose({ ...data, transcription: 'Speaker 2: ' + line }, { C2: line }).answers.C2).toBeUndefined();
  });

  it('não presume escopo quando só a frase incompleta foi verificada', () => {
    const action = 'Preciso que você faça...';
    const text = action + ' O orçamento que você vai me fazer é para a reforma do jardim.';
    const result = compose(caseWith(text), { ...facts, C2: action }, action);
    expect(result).toMatchObject({ intent: false, requestLinked: false, answers: { C2: text } });
  });

  it('aceita um relato com confirmação no final sem validar perguntas ou intenção', () => {
    const report = 'O equipamento apresenta falhas, né?';
    const data = caseWith(report);
    expect(compose(data, { A1: report, C1: report }).answers).toEqual({ A1: report });
    for (const text of ['Como vocês lidam com falhas, né?', 'Você sabe do problema, né?', 'O equipamento apresenta falhas?', 'Vocês têm o problema, entendeu?']) {
      expect(compose(caseWith(text), { A1: text }).answers).toEqual({});
    }
  });

  it('não aceita compromisso unilateral da consultoria', () => {
    const promise = 'Vou agendar com você na próxima quarta.';
    const result = compose(caseWith('Obrigado.\nSpeaker 1: ' + promise), { ...facts, C4: promise });
    expect(result.intent).toBe(false);
    expect(result.answers.C4).toBeUndefined();
  });
});
