import { describe, expect, it } from 'vitest';
import { compareTriage } from '@/lib/human-review/triage';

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
