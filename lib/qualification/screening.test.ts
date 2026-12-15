import { describe, expect, it } from 'vitest';
import { composeQualification, screenConversation } from '@/lib/qualification/engine';

const request = 'Podem me encaminhar uma proposta?';

describe('FR-12 · triagem anterior ao cadastro', () => {
  it.each([
    'Gostaria de receber uma proposta por escrito.',
    'Quero um orçamento de vocês por e-mail.',
    'Aguardo sua proposta.',
    'Preciso da cotação até sexta.',
    'Podem encaminhar o escopo?',
    'Vocês poderiam me enviar o valor da consultoria?',
    'Quanto custa o curso?',
    'Quanto vocês cobrariam por duas turmas?',
    'É possível cotar uma turma de trinta pessoas?',
    'Me orça a visita com deslocamento incluído.',
    'Conseguem incluir a outra planta na proposta?',
    'Não temos orçamento interno, por isso preciso que nos mandem uma proposta formal.',
  ])('preserva literalmente um possível pedido · %s', text => {
    const source = 'Locutor 1: É para qual unidade?\nLocutor 2: ' + text;
    const result = screenConversation(source);
    expect(result?.cue).toBe('pedido');
    expect(source.slice(...result!.span)).toBe(text);
  });

  it.each([
    'Quer que eu envie a proposta?',
    'Vou te enviar uma proposta de diagnóstico.',
    'Nossa cotação está em análise.',
    'Estamos negociando com outras consultorias.',
    'Precisamos revisar os preços antes de assinar.',
    'O departamento de compras fez uma contraproposta.',
    'Revisamos as propostas técnicas e comerciais com os ajustes previstos.',
  ])('distingue negociação ou oferta de solicitação · %s', text => {
    expect(screenConversation(text)?.cue).toBe('mencao');
  });

  it.each([
    'Precisamos avaliar a ação proposta por vocês.',
    'Preciso que você avalie a proposta técnica.',
    'Ele pediu para me enviar uma proposta.',
    'Gostaria de uma proposta de emprego.',
    'Solicito o orçamento anual da área.',
    'Cada aluno deve escrever o que faria se recebesse uma proposta.',
    'Quero uma proposta para uma empresa fictícia.',
    'Quando o comprador diz "me manda uma proposta", qual a resposta?',
    'Quero uma proposta para outro cliente.',
    'Qual é o valor da confiança?',
    'Quanto custa o absenteísmo?',
    'Mande a cópia do escopo que foi assinado para anexar ao relatório.',
    'Se a diretoria aprovar, podemos pedir uma proposta.',
  ])('não abre alerta sem base comercial suficiente · %s', text => {
    expect(screenConversation(text)).toBeUndefined();
  });

  it.each([
    'Retiro o pedido.', 'Não envie a proposta.', 'Não temos mais interesse.',
    'Desconsidera meu pedido, por favor.', 'A proposta comercial foi cancelada.',
    'Não quero mais receber a proposta.', 'Cancela esse pedido.',
  ])('respeita desistência posterior · %s', stop => {
    expect(screenConversation(request + '\nSpeaker 2: ' + stop)).toBeUndefined();
  });

  it.each(['Não cancele a proposta.', 'Não desistimos da compra.', 'Pode cancelar a reunião de quinta.'])(
    'preserva solicitação em aberto · %s', text => {
      expect(screenConversation(request + ' ' + text)?.cue).toBe('pedido');
    });

  it('prioriza o pedido posterior e preserva o intervalo original da transcrição', () => {
    const quote = 'Podem   enviar\tuma proposta?';
    const source = 'Vou te mandar um orçamento.\nSpeaker 2: ' + quote;
    const signal = screenConversation(source);
    expect(signal?.cue).toBe('pedido');
    expect(source.slice(...signal!.span)).toBe(quote);
    expect(screenConversation(source + '\nPodem enviar uma proposta?')?.cue).toBe('mencao');
    expect(screenConversation((request + '\n').repeat(1500))).toBeUndefined();
  });

  it('recorta falas longas em limites de oração e aplica vetos antes do corte', () => {
    const source = 'Voltando ao planejamento das unidades, '.repeat(25) + request;
    const signal = screenConversation(source);
    expect(signal?.cue).toBe('pedido');
    const quote = source.slice(...signal!.span);
    expect(quote.length).toBeLessThanOrEqual(600);
    expect(quote.endsWith(request)).toBe(true);
    expect(screenConversation('Exemplo de simulação, ' + source)).toBeUndefined();
  });

  it('não promove uma pista de preço a resposta comercial ou intenção de compra', () => {
    const transcription = 'Speaker 1: Para qual projeto?\nSpeaker 2: Quanto custa o curso?';
    expect(screenConversation(transcription)?.cue).toBe('pedido');
    const result = composeQualification({ title: '', transcription, pain: '', sides: {} }, {});
    expect(result.answers.C2).toBeUndefined();
    expect(result.intent).toBe(false);
  });
});

describe('prazo de envio e consulta de procedimento', () => {
  it.each([
    'Quando vocês conseguiriam nos encaminhar a cotação do treinamento?',
    'Até que dia você conseguiria me passar o orçamento do piloto?',
    'Em quanto tempo vocês enviam a proposta para nossa equipe?',
    'Qual o prazo para vocês nos enviarem uma proposta técnica?',
    'Para quando vocês conseguem preparar a proposta?',
    'Quando nos enviam uma proposta?',
    'Quando eu posso esperar que vocês me enviem uma proposta?',
    'Dá para vocês encaminharem a cotação ainda esta semana?',
    'Seria possível nos remeter o orçamento até segunda?',
    'Perguntaram quando sai o resultado, podem me enviar a proposta?',
  ])('reconhece pedido de entrega com prazo · %s', question => {
    const source = 'Speaker 1: Fazemos a consultoria.\nSpeaker 2: ' + question;
    const alert = screenConversation(source);
    expect(alert?.cue).toBe('pedido');
    expect(source.slice(...alert!.span)).toBe(question);
  });

  it('não deixa o prazo de execução ou de aceite tomar o lugar do pedido', () => {
    const question = 'Podem me enviar a proposta atualizada?';
    const source = 'Speaker 1: Quando vocês enviam o aceite da proposta?\nSpeaker 2: ' + question;
    const alert = screenConversation(source);
    expect(alert?.cue).toBe('pedido');
    expect(source.slice(...alert!.span)).toBe(question);
  });

  it('retoma a triagem só para uma nova solicitação após a desistência', () => {
    const line = 'Até quando vocês me enviam a proposta da segunda unidade?';
    const source = 'Quando vocês enviam a proposta?\nFechamos com outro fornecedor.\n' + line;
    const alert = screenConversation(source);
    expect(alert?.cue).toBe('pedido');
    expect(source.slice(...alert!.span)).toBe(line);
  });

  it.each([
    'Não fechamos com outro fornecedor.',
    'Sabe se já assinamos com outra empresa?',
    'Vamos fazer uma reunião com a equipe interna.',
    'Não vamos manter o trabalho com a equipe interna.',
    'Não temos interesse em fechar com o concorrente.',
    'Não há interesse em incluir mais uma turma?',
    'Já contratamos outro curso com vocês.',
    'Já assinamos com outra unidade do grupo.',
  ])(
    'preserva o pedido sem fechamento afirmativo · %s', text => {
      expect(screenConversation(request + '\n' + text)?.cue).toBe('pedido');
    });

  it('prioriza o pedido explícito de preço sobre a pergunta de procedimento', () => {
    const source = 'Estou avaliando o treinamento. Quanto custa o curso e como posso obter uma proposta?';
    expect(screenConversation(source)?.cue).toBe('pedido');
  });

  it.each([
    'Vocês me enviariam por e-mail o orçamento do curso?',
    'Até amanhã, você conseguiria nos entregar a proposta?',
    'Gostaríamos que vocês apresentassem à diretoria a cotação do piloto.',
    'Preciso que vocês nos entreguem o orçamento da auditoria.',
    'Manda para a gente a proposta do curso até amanhã.',
  ])('conserva o objeto da entrega nas flexões de tratamento · %s', question => {
    expect(screenConversation(question)?.cue).toBe('pedido');
  });

  it.each([
    'Que documentos vocês exigem para receber a cotação?',
    'É necessário um cadastro para obter um orçamento?',
    'Por qual canal é feito o pedido de proposta comercial?',
  ])('exige contexto de compra para orientar o processo · %s', question => {
    const source = 'Estamos comparando consultorias para o projeto.\n' + question;
    expect(screenConversation(source)?.cue).toBe('mencao');
  });

  it('distingue uma contratação de treinamento de uma encenação comercial', () => {
    const line = 'Mandem a proposta do treinamento de vendas.';
    expect(screenConversation('Vamos contratar um curso presencial.\n' + line)?.cue).toBe('pedido');
    expect(screenConversation('No treinamento de vendas, vamos simular a negociação.\n' + line)).toBeUndefined();
    expect(screenConversation('Vamos contratar um curso presencial.\nExercício de simulação.\n' + line)).toBeUndefined();
  });

  it('reconhece uma consulta de processo com intenção de contratar, sem promover a pedido', () => {
    const question = 'Quais informações devo enviar para obter uma cotação?';
    expect(screenConversation(question)).toBeUndefined();
    const source = 'Queremos contratar o levantamento.\n' + question;
    expect(screenConversation(source)?.cue).toBe('mencao');
  });

  it('mantém a pergunta de procedimento como menção, com citação de uma fala só', () => {
    const question = 'Vocês elaboram alguma cotação?';
    const source = 'Como funciona a contratação?\n' + question + '\nE depois?\nNós enviamos a cotação para análise.';
    const alert = screenConversation(source);
    expect(alert?.cue).toBe('mencao');
    expect(source.slice(...alert!.span)).toBe(question);
    expect(screenConversation(question)).toBeUndefined();
    expect(screenConversation(source + '\nDesistimos da compra.')).toBeUndefined();
  });

  it.each([
    'O cliente perguntou quando vocês conseguiriam enviar a proposta?',
    'Quando vocês entregam o serviço descrito na proposta?',
    'Quando vocês enviam o aceite da proposta?',
    'Quando vocês podem nos enviar a aprovação da proposta?',
    'Vocês me mandariam a ata da reunião sobre a proposta?',
    'Até amanhã, o fornecedor conseguiria nos entregar a proposta?',
    'Me manda a proposta de tema para a votação na assembleia.',
    'Querem uma proposta?\nNão, obrigado, faremos tudo internamente.',
    'Posso enviar uma cotação?\nDecidimos manter o trabalho com a equipe interna.',
    'Posso enviar uma proposta?\nNão, obrigada, decidimos manter o trabalho com a equipe interna.',
    'É possível os concorrentes enviarem a proposta?',
    'Eu poderia remeter a proposta para vocês?',
    'Quando vocês enviam a proposta?\nJá fechamos com outro fornecedor.',
    'Quando vocês enviam a proposta?\nNão há mais interesse.',
    'Quando vocês enviam a proposta?\nNão precisamos mais dessa proposta.',
    'Os parceiros perguntam até quando podem enviar a proposta.',
    'O assunto era “Quando vocês podem mandar a proposta?” e isso foi no ano passado.',
    'Até quando nossa equipe pode enviar uma proposta para vocês?',
    'Quando eu conseguiria mandar a proposta para vocês?',
    'Quando vocês conseguiriam enviar a proposta de emprego?',
    'Quando vocês conseguiriam me passar o orçamento anual da área?',
    'Quando vocês conseguiriam enviar a proposta?\nNão temos mais interesse.',
    'Como funciona?\nVocê faz alguma proposta?\nÉ uma aula de vendas.',
    'Como funciona?\nVocê faz alguma proposta?\nA reunião termina agora.',
    'Quando vocês conseguiriam me encaminhar uma cotação?\nIsso já está incluso no contrato vigente.',
  ])('não transforma contexto incompatível em alerta · %s', source => {
    expect(screenConversation(source)).toBeUndefined();
  });
});

describe('contexto de negociação entre turnos', () => {
  it.each([
    'Speaker 1: Nesta dinâmica eu sou o cliente e você é a consultora.\nSpeaker 2: Vamos lá.\nSpeaker 1: ' + request,
    'Speaker 1: Me passa o preço por unidade?\nSpeaker 2: Está na planilha do contrato vigente.',
    'Speaker 1: Me passa um valor?\nSpeaker 2: Qual é a coluna da medição?',
    'Speaker 1: ' + request + '\nSpeaker 2: Certo.\nSpeaker 1: Decidimos não contratar.',
  ])('descarta exercícios, serviços vigentes, perguntas vagas e recusas · %s', source => {
    expect(screenConversation(source)).toBeUndefined();
  });

  it('usa a decisão próxima sem concatenar falas como se fossem uma citação', () => {
    const line = 'A proposta de vocês chegou ontem.';
    const source = 'Speaker 1: ' + line + '\nSpeaker 2: Quando vai para a diretoria?';
    const signal = screenConversation(source);
    expect(signal?.cue).toBe('mencao');
    expect(source.slice(...signal!.span)).toBe(line);
    expect(screenConversation(line)).toBeUndefined();
  });

  it('não usa uma decisão antiga como contexto de uma nova frase', () => {
    expect(screenConversation('Vamos decidir hoje. ' + 'Mudando de assunto. '.repeat(4) +
      'A proposta de vocês chegou ontem.')).toBeUndefined();
  });
});
