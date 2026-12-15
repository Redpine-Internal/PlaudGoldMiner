import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ask, type MixedAnswers, MAX_CHOICE_OPTIONS } from '@/lib/ai/typesafe-client';
import { QUESTIONS, type QualificationInput } from '@/lib/qualification/engine';
import { qualify } from '@/lib/qualification/judge';

vi.mock('@/lib/ai/typesafe-client', () => ({ ask: vi.fn(), MAX_CHOICE_OPTIONS: 255 }));

const input: QualificationInput = {
  title: 'Falhas', pain: 'Falhas na produção',
  transcription: 'Speaker 1: Como funciona sua produção?\nSpeaker 2: Temos falhas de produção.',
  sides: { 'Speaker 1': 'consultora', 'Speaker 2': 'cliente' },
};

function answer(overrides: MixedAnswers = {}) {
  const answers: MixedAnswers = {};
  for (const key of Object.keys(QUESTIONS)) {
    answers[key] = ['A1', 'G2'].includes(key) ? 0.95 : 0.1;
    answers[key + '_trecho'] = { choice: 'L002', confidence: 0.9, probabilities: {} };
  }
  vi.mocked(ask).mockResolvedValue({ success: true, answers: { ...answers, ...overrides } });
}

beforeEach(() => vi.mocked(ask).mockReset());

describe('julgamento tipado', () => {
  it('faz uma única chamada para todas as perguntas e nunca solicita categoria', async () => {
    answer();
    const result = await qualify(input);
    expect(result).toMatchObject({ attribution: 'marcado', category: 'dor', sampled: false });
    expect(result.answers).toEqual({ A1: 'Temos falhas de produção.', G2: 'Como funciona sua produção?', G2_other: 'Temos falhas de produção.' });
    expect(ask).toHaveBeenCalledTimes(1);
    const [, questions] = vi.mocked(ask).mock.calls[0];
    expect(Object.keys(questions)).toHaveLength(43);
    for (const key of Object.keys(QUESTIONS)) {
      expect(questions[key].kind).toBe('noul');
      if (key !== 'G2') expect(questions[key + '_trecho'].kind).toBe('choice');
    }
  });

  it('não aceita ID inventado, referência ambígua ou escolha sem confirmação', async () => {
    answer({
      A1_trecho: { choice: 'L999', confidence: 1, probabilities: {} },
      C1: 0.88, C1_trecho: { choice: 'L002', confidence: 0.1, probabilities: {} },
    });
    expect((await qualify(input)).answers).toEqual({ G2: 'Como funciona sua produção?', G2_other: 'Temos falhas de produção.' });
  });

  it('considera o diálogo após uma abertura extensa sem confirmação', async () => {
    const opening = 'Speaker 1: Bom dia a todos que estão aqui presentes nesta manhã.\n' +
      'Speaker 2: Muito obrigado pelo convite para participar desta manhã.\n';
    answer({ G2: 0.1, G2_1: 0.1, G2_2: 0.98 });
    const result = await qualify({ ...input, transcription: opening + input.transcription });
    expect(result.answers.G2).toBe('Como funciona sua produção?');
    expect(result.answers.G2_other).toBe('Temos falhas de produção.');
  });

  it('respeita o teto do Choice e preserva o fim da conversa', async () => {
    answer();
    const result = await qualify({ ...input, transcription: 'Speaker 1: Vamos falar do plano.\n'.repeat(400) + input.transcription });
    const [, questions] = vi.mocked(ask).mock.calls[0];
    const ids = Object.keys(questions.A1_trecho.criteria ?? {});
    expect(result.sampled).toBe(true);
    expect(ids.length).toBeLessThanOrEqual(Math.min(65, MAX_CHOICE_OPTIONS));
    expect(ids).toContain('L402');
  });

  it('falha sem vazar conteúdo ou fabricar classificação na indisponibilidade', async () => {
    const message = 'Qualificação indisponível.';
    vi.mocked(ask).mockRejectedValueOnce(new Error('conteúdo reservado'));
    await expect(qualify(input)).rejects.toThrow(message);
    vi.mocked(ask).mockResolvedValueOnce({ success: false, error: { code: 'AUTH', message: 'detalhe' } });
    await expect(qualify(input)).rejects.toThrow(message);
    answer({ A1: NaN });
    await expect(qualify(input)).rejects.toThrow(message);
  });
});
