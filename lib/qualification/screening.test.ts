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
