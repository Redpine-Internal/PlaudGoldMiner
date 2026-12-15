import { describe, expect, it } from 'vitest';
import { checkAppSources, prepareAppSample } from '@/lib/human-review/app-sample';

const source = { id: 'negocio-1', meetingId: 'reuniao-1', sourceRevision: 'a'.repeat(32) };
const row = {
  ...source, client: null, date: '2026-12-01', type: 'reuniao', durationSeconds: null, hybrid: null,
  context: 'Cliente: Temos perdas.', speaker: 'Cliente', pain: 'Perdas',
  prediction: { side: null, pain: null, intent: null },
};
const snapshot = { sources: [source], seenMeetings: [], seenOpportunities: [] };

describe('amostra da fonte do aplicativo', () => {
  it('incorpora a revisão ao lote sem revelá-la aos revisores', () => {
    const { key, blind } = prepareAppSample([row], snapshot, 1);
    expect(key.cases[0]).toMatchObject(source);
    expect(JSON.stringify(blind)).not.toContain(source.sourceRevision);
    checkAppSources(key.cases, snapshot);
    const revision = { ...source, sourceRevision: 'b'.repeat(32) };
    const updated = { ...snapshot, sources: [revision] };
    expect(prepareAppSample([{ ...row, ...revision }], updated, 1).key.batch).not.toBe(key.batch);
    expect(() => checkAppSources(key.cases, updated)).toThrow(/Revisões antigas: 1/);
  });

  it('rejeita fonte alternativa antes do sorteio, revisão ausente e manifesto ambíguo', () => {
    const wrong = { ...row, meetingId: 'outra' };
    expect(() => prepareAppSample([row, wrong], snapshot, 1)).toThrow(/divergentes: 1/);
    expect(() => checkAppSources([{ ...source, sourceRevision: undefined }], snapshot)).toThrow();
    expect(() => checkAppSources([source], { ...snapshot, sources: [source, source] })).toThrow(/repetida/);
  });

  it('impede reutilizar uma reunião com outro negócio ou um negócio em outra reunião', () => {
    for (const prior of [{ seenMeetings: [source.meetingId] }, { seenOpportunities: [source.id] }]) {
      expect(() => checkAppSources([row], { ...snapshot, ...prior })).toThrow(/já usados: 1/);
    }
  });
});
