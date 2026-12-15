import { describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/opportunities/[id]/sources/route';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ pool: { query } }));

describe('GET de fontes de oportunidades', () => {
  it('revalida marcas antigas na conversa certa sem expor a transcrição completa', async () => {
    const transcription = 'Introdução reservada. A frase\noriginal.';
    query.mockResolvedValueOnce({ rows: [
      { id: '1', excerpt: '[fala] A frase original.', transcription },
      { id: '2', excerpt: '[fala] A frase original.', transcription: 'Apenas outra reunião.' },
      { id: '3', excerpt: 'A frase original.', transcription },
      { id: '4', excerpt: '[fala] A frase original.', transcription: null },
    ] });
    const response = await GET(new Request('http://localhost/api/opportunities/id/sources'), {
      params: Promise.resolve({ id: 'id' }),
    });
    const { data } = await response.json();
    expect(query.mock.calls[0][0]).toContain('c.transcription');
    expect(data).toEqual([
      { id: '1', excerpt: 'A frase\noriginal.', fromTranscription: true },
      { id: '2', excerpt: 'A frase original.', fromTranscription: false },
      { id: '3', excerpt: 'A frase original.', fromTranscription: false },
      { id: '4', excerpt: 'A frase original.', fromTranscription: false },
    ]);
  });

  it('separa o rótulo do falante da estimativa, sem atribuir um trecho entre turnos', async () => {
    const transcription = 'Speaker 1: Preciso revisar.\n\nSpeaker 2: Vamos conversar.';
    const speaker_sides = { v: 1, classifiedAt: '2026-12-15', indeterminateShare: 0,
      sides: [{ label: 'Speaker 1', side: 'cliente', confidence: 0.8 }] };
    query.mockResolvedValueOnce({ rows: [
      { id: '1', excerpt: '[fala] Preciso revisar.', transcription, speaker_sides },
      { id: '2', excerpt: '[fala] revisar. Speaker 2: Vamos', transcription, speaker_sides },
    ] });
    const response = await GET(new Request('http://localhost/api'), { params: Promise.resolve({ id:'a' }) });
    const { data } = await response.json();
    expect(data[0]).toMatchObject({speaker: 'Speaker 1',inferredSide:'cliente'});
    expect(data[1]).not.toHaveProperty('speaker');
  });
});
