import { describe, expect, it } from 'vitest';
import { checkMeetingHoldout, meetingFingerprint } from '@/lib/human-review/meeting-holdout';

const row = { meetingId: 'nova', transcription: 'Speaker 1: Qual é a mensalidade?\nSpeaker 2: Vou confirmar.' };
const source = { meetingId: row.meetingId, recordingId: 'of_gravacao1', status: 'processado',
  type: 'reuniao_comercial', ...meetingFingerprint(row.transcription) };
const previous = [{ meetingId: 'antiga', recordingId: 'gravacao2', ...meetingFingerprint('Outro diálogo.') }];
const inventory = { previous, current: [source] };

describe('FR-12 · reuniões completas e inéditas', () => {
  it('devolve só a contagem e a assinatura do lote integral conferido', () => {
    const result = checkMeetingHoldout([row], inventory);
    expect(result).toEqual({ meetings: 1, batch: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(checkMeetingHoldout([row], inventory)).toEqual(result);
  });

  it.each(['treinamento', 'reuniao_interna', 'informal', 'nao_classificado'])('exclui %s', type => {
    expect(() => checkMeetingHoldout([row], { previous, current: [{ ...source, type }] })).toThrow(/inelegível/);
  });

  it('exige o inventário e a revisão integral, sem substituir uma reunião rejeitada', () => {
    expect(() => checkMeetingHoldout([row], { ...inventory, previous: [] })).toThrow();
    expect(() => checkMeetingHoldout([row], { previous, current: [source, source] })).toThrow(/repetida/);
    expect(() => checkMeetingHoldout([{ ...row, transcription: row.transcription.split('\n')[0] }], inventory))
      .toThrow(/integral/);
    expect(() => checkMeetingHoldout([row], { previous, current: [{ ...source, status: 'pendente' }] }))
      .toThrow(/inelegível/);
    expect(() => checkMeetingHoldout([row], { previous, current: [{ ...source, meetingId: 'outra' }] }))
      .toThrow(/ausente/);
  });

  it.each([
    { meetingId: source.meetingId }, { recordingId: 'gravacao1' }, { revision: source.revision },
    meetingFingerprint('Locutor 09: QUAL E A MENSALIDADE!\nLocutor 3: Vou    confirmar'),
  ])('recusa reutilização por qualquer identidade do histórico', prior => {
    expect(() => checkMeetingHoldout([row], { ...inventory, previous: [{ ...previous[0], ...prior }] }))
      .toThrow(/já utilizada/);
  });

  it('recusa duplicatas internas mesmo com IDs e formatação diferentes', () => {
    const copy = { meetingId: 'outra', transcription: row.transcription.toUpperCase() };
    const copied = { ...source, meetingId: copy.meetingId, recordingId: null, ...meetingFingerprint(copy.transcription) };
    expect(() => checkMeetingHoldout([row, copy], { previous, current: [source, copied] })).toThrow(/duplicada/);
    expect(() => checkMeetingHoldout([row, row], inventory)).toThrow(/duplicada/);
    expect(() => meetingFingerprint('Speaker 3: ...')).toThrow(/sem conteúdo/);
  });

  it('bloqueia cópia de uma revisão nova de reunião antiga mesmo fora do lote', () => {
    const revised = { ...source, meetingId: 'antiga', recordingId: null };
    const duplicate = { ...source, recordingId: null };
    const current = [duplicate, revised];
    for (const order of [current, current.toReversed()]) {
      expect(() => checkMeetingHoldout([row], { previous, current: order })).toThrow(/já utilizada/);
    }
  });

  it('segue uma cadeia de gravações e textos compartilhados entre candidatas', () => {
    const other = { meetingId: 'outra', transcription: 'O preço mudou após a reunião.' };
    const last = { ...source, meetingId: other.meetingId, recordingId: null, ...meetingFingerprint(other.transcription) };
    const bridge = { ...last, meetingId: 'intermediaria', recordingId: 'gravacao1' };
    const current = [last, bridge, source];
    expect(() => checkMeetingHoldout([other], { previous, current })).not.toThrow();
    expect(() => checkMeetingHoldout([row, other], { previous, current })).toThrow(/duplicada/);
  });
});
