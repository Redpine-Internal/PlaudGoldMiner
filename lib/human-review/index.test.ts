import { describe, expect, it } from 'vitest';
import { analyze, prepare } from '@/lib/human-review';
import { renderReview } from '@/lib/human-review/form';

function example(i: number) {
  return {
    id: 'private-id-' + i, meetingId: 'meeting-' + i, client: 'organization-' + i,
    date: '2026-12-01', type: 'reunião', durationSeconds: 600, hybrid: false,
    context: 'A: Perco horas com isso. B: Entendi.', speaker: 'A', pain: 'Perda de tempo',
    intent: 'Resolver o problema',
    prediction: { side: 'cliente', pain: true, intent: false, score: i, recurrence: 3, category: 'privada' },
  };
}

function review(key: ReturnType<typeof prepare>['key'], reviewer = 'rev1') {
  return {
    version: 1, humanReview: true, batch: key.batch, reviewer,
    labels: key.cases.map(c => ({ token: c.token, side: 'cliente', pain: true, intent: false })),
  };
}

describe('amostra cega', () => {
  it('normaliza o lado retornado pelo classificador de falantes', () => {
    const item = example(1);
    item.prediction.side = 'consultoria';
    const { key } = prepare([item]);
    expect(key.cases[0].prediction.side).toBe('consultora');
  });

  it('balanceia estratos e mantém a seleção ao reordenar ou mudar previsões', () => {
    const rare = { ...example(1), date: '2026-11-01', type: 'aula', durationSeconds: 3600, hybrid: true };
    const cases = [rare, example(2), example(3), example(4), { ...example(4), id: 'another' }];
    const { key } = prepare(cases, 2);
    expect(key.cases.map(c => c.id)).toContain(rare.id);
    expect(prepare([...cases].reverse(), 2).key).toEqual(key);
    const revised = prepare(cases.map(c => ({ ...c, prediction: { ...c.prediction, score: 0 } })), 2);
    expect(revised.key.cases.map(c => c.id)).toEqual(key.cases.map(c => c.id));
    expect(prepare(cases).key.cases).toHaveLength(4);
    expect(() => prepare([...cases, rare])).toThrow(/duplicado/);
    expect(() => prepare([rare, { ...rare, id: 'z', client: 'changed' }])).toThrow(/divergentes/);
  });

  it('isola período e clientes, excluindo históricos e metadados desconhecidos', () => {
    const cases = [
      example(1), { ...example(2), client: 'organization-1', date: '2026-11-30' },
      { ...example(3), client: null }, { ...example(4), date: null },
      { ...example(5), client: 'organization-4' }, example(6),
    ];
    const { key } = prepare(cases, 10, 'seed', '2026-12-01');
    expect(key.cases.map(c => c.id)).toEqual([example(6).id]);
    expect(() => prepare(cases, 10, 'seed', '2027-01-01')).toThrow(/elegível/);
  });

  it('oculta metadados e previsões, escapa trechos e proíbe chamadas externas', () => {
    const { blind } = prepare([{ ...example(1), context: '</script><img src=x>', speaker: '<A>' }]);
    const html = renderReview(blind);
    expect(html).toContain('&lt;/script&gt;&lt;img src=x&gt;');
    expect(html).toContain('&lt;A&gt;');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/private-id|organization-|meeting-|privada|prediction|<img|2026-12-01/);
  });
});

describe('análise das revisões', () => {
  const { key } = prepare([example(1), example(2), example(3)]);
  const first = review(key);
  it('rejeita lotes alheios, duplicatas, previsões automáticas e respostas parciais', () => {
    for (const invalid of [
      { ...first, batch: 'otro' }, { ...first, humanReview: false },
      { ...first, labels: first.labels.slice(1) }, { ...first, labels: first.labels.map(() => first.labels[0]) },
      { ...first, prediction: true },
    ]) expect(() => analyze(key, [invalid])).toThrow();
    expect(() => analyze(key, [first, { ...first, reviewer: 'REV1' }])).toThrow(/repetido/);
    expect(() => analyze(key, [])).toThrow();
    expect(analyze(key, [first]).preliminary).toBe(true);
  });

  it('mostra discordâncias e abstenções sem convertê-las em negativas', () => {
    const second = review(key, 'rev2');
    const result = analyze(key, [first, { ...second, labels: second.labels.map((v, i) => ({
      ...v, pain: [false, null, true][i], side: 'consultora',
    })) }]);
    expect(result.overall.pain).toMatchObject({
      abstentions: 1, disagreements: ['R001'], evaluated: 1, precision: 1, pairAgreement: 0.5,
    });
    expect(result.overall.side).toMatchObject({ evaluated: 0, precision: null, pairAgreement: 0 });
    expect(result.overall.intent).toMatchObject({ evaluated: 3, precision: null, accuracy: 1 });
    expect(result.preliminary).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/private-id|organization-|meeting-/);
  });

  it('separa ausência de hipótese, previsão indeterminada e erro de atribuição', () => {
    const { key } = prepare([{
      ...example(1), intent: null, prediction: { side: 'indeterminado', pain: null, intent: null },
    }, example(2)]);
    const r = review(key);
    const { overall } = analyze(key, [{ ...r, labels: r.labels.map(v => ({
      ...v, intent: null, side: 'consultora',
    })) }]);
    expect(overall.intent).toMatchObject({ applicable: 1, abstentions: 1, accuracy: null });
    expect(overall.side).toMatchObject({ predictionCoverage: 0.5, fp: 1, precision: 0 });
    expect(overall.pain).toMatchObject({ predictionCoverage: 0.5, precision: 1 });
    expect(() => analyze(key, [r])).toThrow(/incompatível/);
  });

  it('separa leituras de IA, mede a perda de diálogos e impede validação humana fictícia', () => {
    const machine = {
      version: 1, batch: key.batch, reviewer: 'machine', reviewKind: 'ai',
      labels: first.labels.map(label => ({ ...label, dialogue: true })),
    };
    const marked = { ...key, cases: key.cases.map((row, i) => ({
      ...row, prediction: { ...row.prediction, dialogue: [false, null, true][i] },
    })) };
    const result = analyze(marked, [machine, { ...machine, reviewer: 'second' }]);
    expect(result).toMatchObject({
      preliminary: true, reviewKind: 'ai', reviewers: 2,
      overall: { dialogue: { tp: 1, fn: 1, positiveWithoutPrediction: ['R002'], positiveDetectionRate: 1 / 3 } },
    });
    expect(result.intentComparison.caution).toContain('sem validação humana');
    expect(() => analyze(marked, [machine, first])).toThrow(/separados/);
    expect(() => analyze(marked, [{ ...machine, humanReview: true }])).toThrow();
    expect(analyze(key, [first]).reviewKind).toBe('human');
  });

  it('mede positivos não atendidos, mesmo com precisão perfeita nos casos avaliados', () => {
    const { key } = prepare([true, false, null, null, null].map((intent, i) => ({
      ...example(i), prediction: { ...example(i).prediction, intent },
    })));
    const r = review(key);
    const labels = r.labels.map((v, i) => ({
      ...v, intent: [true, true, true, false, null][Number(key.cases[i].id.slice(-1))],
    }));
    const result = analyze(key, [{ ...r, labels }]);
    const missed = key.cases.find(c => c.id === example(2).id)!.token;
    expect(result.overall.intent).toMatchObject({
      precision: 1, tp: 1, fn: 1, evaluated: 2, unanimous: 4, abstentions: 1,
      confirmedPositives: 3, positiveWithoutPrediction: [missed], positiveDetectionRate: 1 / 3,
    });
    expect(result.breakdown.find(d => d.dimension === 'month')!.groups[0].intent)
      .toEqual(result.overall.intent);
  });

  it('distingue zero detecções de falta de consenso quando a IA não respondeu', () => {
    const { key } = prepare([{ ...example(1), prediction: { side: 'indeterminado', pain: null, intent: null } }]);
    const r = review(key);
    const one = analyze(key, [r]).overall;
    expect(one.side).toMatchObject({
      positiveWithoutPrediction: ['R001'], positiveDetectionRate: 0, precision: null, fn: 0,
    });
    expect(one.intent.positiveDetectionRate).toBeNull();
    const second = { ...review(key, 'rev2'), labels: [{ ...r.labels[0], side: 'consultora', pain: null }] };
    const both = analyze(key, [r, second]).overall;
    expect(both.side).toMatchObject({ disagreements: ['R001'], confirmedPositives: 0, positiveDetectionRate: null });
    expect(both.pain).toMatchObject({ abstentions: 1, confirmedPositives: 0, positiveDetectionRate: null });
  });

  it('compara os mesmos casos, conta empates pela metade e preserva a falta de dados', () => {
    const { key } = prepare([1, 2, 3].map(i => ({
      ...example(i), prediction: { ...example(i).prediction, intent: i === 1, category: i === 2 ? null : 'teste' },
    })));
    const r = review(key);
    const labels = r.labels.map((label, i) => ({ ...label, intent: key.cases[i].id === example(3).id }));
    const { intentComparison } = analyze(key, [{ ...r, labels }]);
    expect(intentComparison.baseline.n).toEqual(3);
    expect(intentComparison.matched).toMatchObject({
      n: 2, score: { auc: 1 }, recurrence: { auc: 0.5 }, qualification: { auc: 0 },
    });
    expect(intentComparison.categories).toEqual([{ category: 'teste', n: 2, positives: 1, intentRate: 0.5 }]);
    expect(analyze(key, [r]).intentComparison.matched.score.auc).toBeNull();
  });
});

describe('protocolo comercial de IA', () => {
  function sample(size: number) {
    const items = Array.from({ length: size }, (_, i) => ({
      ...example(i), prediction: { ...example(i).prediction, intent: true, request: true, lead: true },
    }));
    const { key } = prepare(items, size);
    const ai = {
      version: 1, reviewKind: 'ai', reviewer: 'ai1', batch: key.batch,
      labels: review(key).labels.map(v => ({ ...v, dialogue: true, intent: true, request: true, lead: true })),
    };
    return { items, key, ai, other: { ...ai, reviewer: 'ai2' } };
  }

  it('diferencia o protocolo antigo de abstenções e rejeita lotes mistos antes e depois da seleção', () => {
    const { items, key, ai, other } = sample(2);
    const legacy = prepare([example(0), example(1)]).key;
    const oldAI = {
      ...ai, batch: legacy.batch,
      labels: review(legacy).labels.map(v => ({ ...v, dialogue: true })),
    };
    const report = analyze(legacy, [oldAI]);
    expect(report.overall).not.toHaveProperty('request');
    expect(report.breakdown[0].groups[0]).not.toHaveProperty('lead');
    expect(() => prepare([items[0], example(1)], 1)).toThrow(/protocolos/);
    expect(() => prepare([{ ...items[0], prediction: { ...example(0).prediction, lead: true } }])).toThrow(/request/);
    expect(() => analyze({ ...key, cases: [key.cases[0], legacy.cases[1]] }, [ai])).toThrow(/protocolos/);
    expect(() => analyze(key, [ai, { ...oldAI, reviewer: 'old', batch: key.batch }])).toThrow(/protocolos/);
    expect(() => analyze(legacy, [{ ...ai, batch: legacy.batch }])).toThrow(/protocolos/);
    expect(() => analyze(key, [ai, { ...other, labels: [other.labels[0], oldAI.labels[1]] }])).toThrow(/protocolos/);
    expect(() => analyze(key, [{ ...ai, labels: ai.labels.map(v => ({ ...v, lead: undefined })) }])).toThrow(/lead/);
    expect(() => analyze(key, [review(key)])).toThrow(/protocolos/);
  });

  it('mede pedidos e pistas independentemente da hipótese de intenção e conta as omissões no intervalo', () => {
    const { key, ai, other } = sample(3);
    key.cases[0].hasIntent = false;
    key.cases[0].prediction.intent = null;
    key.cases[1].prediction.request = null;
    key.cases[2].prediction.request = false;
    const labels = ai.labels.map((v, i) => ({ ...v, intent: i === 0 ? null : true, lead: i === 2 ? null : false }));
    const { overall } = analyze(key, [{ ...ai, labels }, { ...other, labels }]);
    expect(overall.intent.applicable).toBe(2);
    expect(overall.request).toMatchObject({
      applicable: 3, precision: 1, confirmedPositives: 3, tp: 1, fn: 1, positiveWithoutPrediction: ['R002'],
      positiveDetectionRate: 1 / 3, technicalStatus: 'inconclusive',
    });
    expect(overall.request!.precisionLower95).toBeCloseTo(0.206549, 5);
    expect(overall.request!.positiveDetectionRateLower95).toBeCloseTo(0.061492, 5);
    expect(overall.side.precisionLower95).toBeCloseTo(0.438503, 5);
    expect(overall.lead).toMatchObject({
      fp: 2, precisionLower95: 0, confirmedPositives: 0, positiveDetectionRateLower95: null,
      abstentions: 2, unanimityRate: 2 / 3, technicalStatus: 'inconclusive',
    });
  });

  it('não trata ausência de resposta, poucos positivos ou uma só leitura como validação', () => {
    const { key, ai, other } = sample(12);
    expect(analyze(key, [ai]).overall.request!.technicalStatus).toBe('inconclusive');
    const complete = analyze(key, [ai, other]);
    expect(complete.preliminary).toBe(true);
    expect(complete.overall.request!.technicalStatus).toBe('meets_thresholds');
    expect(complete.overall.intent.technicalStatus).toBe('meets_thresholds');
    expect(complete.breakdown.find(d => d.dimension === 'client')!.groups[0].lead!.technicalStatus)
      .toBe('inconclusive');
    key.cases[0].prediction.lead = null;
    for (const row of key.cases) row.prediction.request = null;
    const { overall } = analyze(key, [ai, other]);
    expect(overall.lead).toMatchObject({ precision: 1, technicalStatus: 'inconclusive' });
    expect(overall.request).toMatchObject({
      predicted: 0, precisionLower95: null, positiveDetectionRateLower95: 0, technicalStatus: 'inconclusive',
    });
  });

  it('exige precisão, alcance, unanimidade e suporte dos dois limites inferiores', () => {
    const { key, ai, other } = sample(20);
    const labels = ai.labels.map((v, i) => ({ ...v, request: i >= 3, lead: i >= 2 }));
    const second = labels.map((v, i) => ({ ...v, intent: i >= 5 }));
    const { overall } = analyze(key, [{ ...ai, labels }, { ...other, labels: second }]);
    expect(overall.intent).toMatchObject({ unanimityRate: 0.75, technicalStatus: 'below_threshold' });
    expect(overall.request).toMatchObject({ precision: 0.85, technicalStatus: 'below_threshold' });
    expect(overall.lead).toMatchObject({ precision: 0.9, technicalStatus: 'inconclusive' });
    for (const row of key.cases.slice(0, 5)) row.prediction.request = false;
    expect(analyze(key, [ai, other]).overall.request).toMatchObject({
      precision: 1, positiveDetectionRate: 0.75, technicalStatus: 'below_threshold',
    });
    key.cases[0].prediction.request = true;
    expect(analyze(key, [ai, other]).overall.request).toMatchObject({
      precision: 1, positiveDetectionRate: 0.8, technicalStatus: 'inconclusive',
    });
  });
});
