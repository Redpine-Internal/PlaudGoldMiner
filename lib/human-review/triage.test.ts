import { describe, expect, it } from 'vitest';
import { auditScreenedAlerts, compareTriage } from '@/lib/human-review/triage';

const quote = 'Podem nos enviar a proposta do projeto?';
const packet = { batch: 'sample', cases: [{ token: 'T01', context: 'Cliente: ' + quote }] };
const item = { token: 'T01', kind: 'pedido', quote };
const extracted = { batch: packet.batch, items: [item] };
const review = { batch: packet.batch, reviewer: 'tester', labels: [{ token: 'T01', request: true, lead: true }] };

describe('contraprova sem oportunidades previamente mineradas', () => {
  it('confere a citação e preserva a privacidade do relatório', () => {
    const result = compareTriage(packet, extracted, [review]);
    expect(result.contextual.request).toMatchObject({ tp: 1, technicalStatus: 'inconclusive' });
    expect(result.lexical.lead).toMatchObject({ tp: 1 });
    expect(JSON.stringify(result)).not.toContain(quote);
  });

  it.each(['Cliente: outra frase sem pedido.', quote + ' ' + quote])('contabiliza a evidência inválida como perda · %s', context => {
    const result = compareTriage({ ...packet, cases: [{ token: item.token, context }] }, extracted, [review]);
    expect(result.rejected).toEqual(['T01']);
    expect(result.contextual.lead).toMatchObject({ fn: 1, confirmedPositives: 1 });
  });

  it.each(['Solicito cotação.', 'Mandem a proposta.'])('preserva pedido curto · %s', text => {
    const result = compareTriage({ ...packet, cases: [{ token: item.token, context: text }] },
      { ...extracted, items: [{ ...item, quote: text }] }, [review]);
    expect(result.contextual.request?.tp).toBe(1);
  });

  it('recusa misturas de lotes, rótulos incoerentes e repetições', () => {
    for (const invalid of [{ ...extracted, batch: 'different' }, { ...extracted, items: [item, item] },
      { ...extracted, items: [{ ...item, token: 'T02' }] }]) {
      expect(() => compareTriage(packet, invalid, [review])).toThrow();
    }
    expect(() => compareTriage(packet, extracted, [{ ...review, labels: [{ ...review.labels[0], lead: false }] }])).toThrow();
    expect(() => compareTriage(packet, extracted, [review, review])).toThrow();
  });
});

describe('auditoria dos alertas no acervo integral', () => {
  const cases = ['pedido', 'mencao', 'mencao', null].map((kind, i) => ({
    token: 'S' + i, meetingId: 'privada' + i, revision: String(i).repeat(64),
    linked: i > 0, primary: i === 2, kind,
  }));
  const first = { batch: 'acervo', reviewer: 'um', labels: [
    { token: 'S0', request: true, lead: true },
    { token: 'S1', request: false, lead: true },
    { token: 'S2', request: false, lead: false },
  ] };
  const next = { ...first, reviewer: 'dois' };
  const source = { batch: 'acervo', cases };

  it('distingue menção contestada, pedido fora do cadastro e fonte principal', () => {
    const second = structuredClone(next);
    second.labels[1].lead = false;
    const result = auditScreenedAlerts(source, [first, second]);
    expect(result).toMatchObject({
      meetings: 4, unreviewed: 1,
      overall: { alerts: 3, lead: { confirmed: 1, rejected: 1, unresolved: 1, confirmedAlertShare: 1 / 3 } },
      requests: { request: { confirmed: 1 } }, unlinked: { request: { confirmed: 1 } },
      secondaryOnly: { lead: { unresolved: 1 } }, primary: { lead: { rejected: 1 } },
    });
    expect(JSON.stringify(result)).not.toMatch(/privada|S0|positiveDetectionRate|technicalStatus/);
  });

  it('não declara abstenção como rejeição nem valida negativos sem revisão', () => {
    const result = auditScreenedAlerts(source, [first, { ...next, labels: next.labels.map(l => ({
      ...l, request: null, lead: null,
    })) }]);
    expect(result.overall.lead).toMatchObject({ unresolved: 3, rejected: 0, confirmed: 0 });
    const blank = auditScreenedAlerts({ ...source, cases: cases.slice(-1) }, [first, next].map(v => ({ ...v, labels: [] })));
    expect(blank.overall.request.confirmedAlertShare).toBeNull();
    expect(blank.unreviewed).toBe(1);
  });

  it('rejeita duplicatas, lotes mistos e cobertura seletiva de alertas', () => {
    for (const field of ['token', 'meetingId', 'revision'] as const) {
      const duplicate = structuredClone(source);
      duplicate.cases[1][field] = cases[0][field];
      expect(() => auditScreenedAlerts(duplicate, [first, next])).toThrow();
    }
    for (const votes of [[first], [first, first], [first, { ...next, batch: 'outro' }],
      [first, { ...next, labels: next.labels.slice(1) }], [first, { ...next, labels: [...next.labels, next.labels[0]] }]]) {
      expect(() => auditScreenedAlerts(source, votes)).toThrow();
    }
  });
});
