import { describe, expect, it } from 'vitest';
import { composeQualification as compose, type QualificationInput } from '@/lib/qualification/engine';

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

  it('aplica o atalho somente ao escopo fechado e reconhece pedido em forma de pergunta', () => {
    expect(composeQualification(input, { G2, G1, A1, B1, B3 })).toMatchObject({
      category: 'intencao_com_gatilho', modality: 'pontual', intent: true,
    });
    for (const extra of [{ C1 }, { C2 }, { C4 }]) {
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
    expect(result.answers).toEqual({ A2, A3: A2, B1, B2, B3, C4, E3 });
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
