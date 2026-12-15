import { createHash } from 'node:crypto';
import { z } from 'zod';

const text = z.string().trim().min(1);
const side = z.enum(['cliente', 'consultora']);
const commercialFields = { request: z.boolean().nullish(), lead: z.boolean().nullish() };

// Um campo ausente identifica o protocolo antigo. No novo, abstenção é null.
function commercialProtocol(row: object) {
  if (!('request' in row) && !('lead' in row)) return false;
  if (!('request' in row) || !('lead' in row) || row.request === undefined || row.lead === undefined)
    throw new Error('O protocolo comercial exige request e lead em cada caso.');
  return true;
}

function checkProtocol(rows: object[], expected = commercialProtocol(rows[0])) {
  if (rows.some(row => commercialProtocol(row) !== expected))
    throw new Error('Não misture protocolos comerciais no mesmo lote.');
  return expected;
}

const prediction = z.strictObject({
  side: z.union([side, z.literal('indeterminado'), z.literal('consultoria')])
    .transform(value => value === 'consultoria' ? 'consultora' as const : value).nullable(),
  pain: z.boolean().nullable(),
  intent: z.boolean().nullable(),
  score: z.number().nullish(),
  recurrence: z.number().int().nonnegative().nullish(),
  category: text.nullish(),
  dialogue: z.boolean().nullish(),
  ...commercialFields,
});
const candidate = z.object({
  id: text, meetingId: text, sourceRevision: text.optional(), client: text.nullable(), date: z.iso.date().nullable(),
  type: text, durationSeconds: z.number().nonnegative().nullable(), hybrid: z.boolean().nullable(),
  context: text, speaker: text.nullable(), pain: text, intent: text.nullish(), prediction,
}).refine(c => c.intent || c.prediction.intent === null, 'Falta a hipótese de intenção.');
const dimensions = ['type', 'duration', 'hybrid', 'client', 'month'] as const;
const strata = z.strictObject({
  type: text, duration: text, hybrid: text, client: text.nullable(), month: text.nullable(),
});
const keySchema = z.strictObject({
  version: z.literal(1), batch: text, seed: text, cutoff: z.iso.date().nullable(),
  requested: z.number().int().positive(), candidates: z.number().int(), eligibleMeetings: z.number().int(),
  cases: z.array(z.strictObject({
    token: text, id: text, meetingId: text, sourceRevision: text.optional(), strata, prediction,
    hasIntent: z.boolean(), hasSpeaker: z.boolean(),
  })).min(1),
});
const labelSchema = z.strictObject({
  token: text, side: side.nullable(), pain: z.boolean().nullable(), intent: z.boolean().nullable(),
});
const submission = z.strictObject({
  version: z.literal(1), batch: text, reviewer: z.string().regex(/^[A-Za-z0-9_-]{2,32}$/),
  labels: z.array(labelSchema),
});
const reviewSchema = z.union([
  submission.extend({ humanReview: z.literal(true) }),
  submission.extend({
    reviewKind: z.literal('ai'),
    labels: z.array(labelSchema.extend({ dialogue: z.boolean().nullable(), ...commercialFields })),
  }),
]);
export type BlindPacket = {
  batch: string;
  cases: Array<{ token: string; context: string; speaker: string | null; pain: string; intent: string | null }>;
};
type KeyCase = z.infer<typeof keySchema>['cases'][number];
type Candidate = z.infer<typeof candidate>;

function digest(...data: unknown[]) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function classify(c: Candidate) {
  const seconds = c.durationSeconds;
  return {
    type: c.type,
    duration: seconds === null ? 'desconhecida' : seconds < 900 ? '<15min' : seconds < 3600 ? '15–59min' : '60min+',
    hybrid: c.hybrid === null ? 'desconhecido' : c.hybrid ? 'sim' : 'não',
    client: c.client, month: c.date?.slice(0, 7) ?? null,
  };
}

/** Greedy marginal balancing. A prediction is never used to select a case. */
export function prepare(input: unknown, size = 24, seed = 'auditoria-1', cutoff?: string) {
  const candidates = z.array(candidate).min(1).parse(input);
  checkProtocol(candidates.map(c => c.prediction));
  z.number().int().positive().parse(size);
  text.parse(seed);
  if (cutoff !== undefined) z.iso.date().parse(cutoff);
  const ids = new Set<string>();
  const meetings = new Map<string, string>();
  const excludedClients = new Set<string | null>();
  for (const c of candidates) {
    if (ids.has(c.id)) throw new Error('Identificador de caso duplicado.');
    ids.add(c.id);
    const signature = digest(c.client, c.date, c.type, c.hybrid, c.durationSeconds);
    if (meetings.has(c.meetingId) && meetings.get(c.meetingId) !== signature)
      throw new Error('Metadados divergentes na mesma reunião.');
    meetings.set(c.meetingId, signature);
    if (cutoff && (!c.client || !c.date || c.date < cutoff)) excludedClients.add(c.client);
  }
  const pool = candidates
    .filter(c => !excludedClients.has(c.client))
    .map(c => ({ c, strata: classify(c), rank: digest(seed, c.id) }))
    .sort((a, b) => a.rank.localeCompare(b.rank));
  const eligibleMeetings = new Set(pool.map(({ c }) => c.meetingId)).size;
  if (!eligibleMeetings) throw new Error('Nenhuma reunião elegível para o corte.');
  const selected: typeof pool = [];
  const used = new Set<string>();
  const counts = dimensions.map(() => new Map<string | null, number>());
  while (selected.length < Math.min(size, eligibleMeetings)) {
    let best = -1;
    let next = pool[0];
    for (const item of pool) {
      if (used.has(item.c.meetingId)) continue;
      const score = dimensions.reduce((sum, d, i) =>
        sum + 1 / (1 + (counts[i].get(item.strata[d]) ?? 0)), 0);
      if (score > best) { best = score; next = item; }
    }
    used.add(next.c.meetingId);
    selected.push(next);
    dimensions.forEach((d, i) => {
      const value = next.strata[d];
      counts[i].set(value, (counts[i].get(value) ?? 0) + 1);
    });
  }
  const batch = digest('human-review-v1', seed, cutoff, selected.map(item => item.c));
  const blind: BlindPacket = { batch, cases: [] };
  const cases = selected.map(({ c, strata }, i) => {
    const token = 'R' + String(i + 1).padStart(3, '0');
    blind.cases.push({ token, context: c.context, speaker: c.speaker, pain: c.pain, intent: c.intent ?? null });
    return {
      token, id: c.id, meetingId: c.meetingId, strata, prediction: c.prediction,
      ...(c.sourceRevision === undefined ? {} : { sourceRevision: c.sourceRevision }),
      hasIntent: !!c.intent, hasSpeaker: !!c.speaker,
    };
  });
  const key = keySchema.parse({
    version: 1, batch, seed, cutoff: cutoff ?? null, requested: size,
    candidates: candidates.length, eligibleMeetings, cases,
  });
  return { key, blind };
}

type Task = 'side' | 'pain' | 'intent' | 'dialogue' | 'request' | 'lead';
const ratio = (n: number, d: number) => d ? n / d : null;

// Limite inferior do intervalo bilateral de Wilson de 95% sem correção de continuidade.
function lower95(successes: number, total: number) {
  if (!total) return null;
  if (!successes) return 0;
  const z = 1.959963984540054;
  const p = successes / total;
  return (successes + z * z / 2 - z * Math.sqrt(successes * (1 - p) + z * z / 4)) / (total + z * z);
}

// O intervalo de Wilson é simétrico ao trocar sucessos e insucessos.
function upper95(successes: number, total: number) {
  const complement = lower95(total - successes, total);
  return complement === null ? null : 1 - complement;
}

const PRECISION_FLOOR = 0.75;
const DETECTION_FLOOR = 0.65;

// Diagnóstico técnico descritivo. Mesmo o atendimento dos limites não autoriza ativação.
function technicalStatus(reviewers: number, m: {
  tp: number; fp: number; confirmedPositives: number; unanimityRate: number | null;
  precision: number | null; positiveDetectionRate: number | null;
  precisionLower95: number | null; positiveDetectionRateLower95: number | null;
  precisionUpper95: number | null; positiveDetectionRateUpper95: number | null;
}) {
  if (reviewers < 2 || m.unanimityRate === null) return 'inconclusive';
  // Se até o teto fica abaixo do piso conservador, essa dimensão já falhou.
  // Isso inclui a perda de positivos mesmo sem alertas para medir a precisão.
  if ((m.positiveDetectionRateUpper95 !== null && m.positiveDetectionRateUpper95 < DETECTION_FLOOR) ||
      (m.precisionUpper95 !== null && m.precisionUpper95 < PRECISION_FLOOR)) return 'below_threshold';
  const predictedPositives = m.tp + m.fp;
  // Quando nem um resultado perfeito alcançaria o limite, falta amostra.
  if (m.precision === null || m.positiveDetectionRate === null ||
      m.precisionLower95 === null || m.positiveDetectionRateLower95 === null ||
      (lower95(predictedPositives, predictedPositives) ?? 0) < PRECISION_FLOOR ||
      (lower95(m.confirmedPositives, m.confirmedPositives) ?? 0) < DETECTION_FLOOR) return 'inconclusive';
  if (m.unanimityRate < 0.8 || m.precision < 0.9 || m.positiveDetectionRate < 0.8) return 'below_threshold';
  return m.precisionLower95 >= PRECISION_FLOOR && m.positiveDetectionRateLower95 >= DETECTION_FLOOR
    ? 'meets_thresholds' : 'inconclusive';
}

// Fraction of positive/negative pairs ranked correctly. Ties get half credit.
function ranking(rows: { actual: boolean; prediction: KeyCase['prediction'] }[],
                 field: 'score' | 'recurrence' | 'intent') {
  let pairs = 0, wins = 0, ties = 0;
  const negatives = rows.filter(r => !r.actual);
  for (const positive of rows.filter(r => r.actual)) {
    const value = Number(positive.prediction[field]);
    for (const negative of negatives) {
      const other = Number(negative.prediction[field]);
      pairs++;
      if (value === other) ties++;
      if (value > other) wins++;
    }
  }
  return { pairs, wins, ties, auc: ratio(wins + ties / 2, pairs) };
}

export function analyze(input: unknown, submissions: unknown[]) {
  const key = keySchema.parse(input);
  const commercial = checkProtocol(key.cases.map(c => c.prediction));
  const tokens = new Set(key.cases.map(c => c.token));
  if (tokens.size !== key.cases.length) throw new Error('Identificador repetido no gabarito.');
  if (new Set(key.cases.map(c => c.id)).size !== key.cases.length)
    throw new Error('Caso repetido no gabarito.');
  if (new Set(key.cases.map(c => c.meetingId)).size !== key.cases.length)
    throw new Error('Reunião repetida no gabarito.');
  const reviewers = new Set<string>();
  if (!submissions.length) throw new Error('Forneça ao menos uma revisão.');
  const parsed = submissions.map(input => reviewSchema.parse(input));
  const ai = 'reviewKind' in parsed[0];
  if (parsed.some(review => ('reviewKind' in review) !== ai))
    throw new Error('Analise leituras de IA e revisões humanas em relatórios separados.');
  const reviews = parsed.map(review => {
    const reviewer = review.reviewer.toLowerCase();
    if (review.batch !== key.batch) throw new Error('Revisão de outro lote.');
    if (reviewers.has(reviewer)) throw new Error('Revisor repetido.');
    reviewers.add(reviewer);
    checkProtocol(review.labels, commercial);
    const labels = new Map(review.labels.map(label => [label.token, {
      ...label, dialogue: 'dialogue' in label ? label.dialogue : null,
      request: 'request' in label ? label.request ?? null : null,
      lead: 'lead' in label ? label.lead ?? null : null,
    }] as const));
    if (labels.size !== tokens.size || labels.size !== review.labels.length)
      throw new Error('Rótulos incompletos ou duplicados.');
    for (const c of key.cases) {
      const label = labels.get(c.token);
      if (!label || (!c.hasIntent && label.intent !== null) || (!c.hasSpeaker && label.side !== null))
        throw new Error('Rótulo incompatível com o caso.');
    }
    return labels;
  });

  function measure(rows: KeyCase[], task: Task) {
    let applicable = 0, predicted = 0, abstentions = 0, unanimous = 0;
    let tp = 0, tn = 0, fp = 0, fn = 0, comparablePairs = 0, agreeingPairs = 0;
    const disagreements: string[] = [];
    const positiveWithoutPrediction: string[] = [];
    const unresolvedAlerts: string[] = [];
    for (const row of rows) {
      if ((task === 'intent' && !row.hasIntent) || (task === 'side' && !row.hasSpeaker)) continue;
      applicable++;
      const hypothesis = row.prediction[task];
      const available = hypothesis != null && hypothesis !== 'indeterminado';
      if (available) predicted++;
      const votes = reviews.map(r => r.get(row.token)![task]).filter(v => v !== null);
      abstentions += reviews.length - votes.length;
      for (let i = 0; i < votes.length; i++) {
        for (let j = i + 1; j < votes.length; j++) {
          comparablePairs++;
          if (votes[i] === votes[j]) agreeingPairs++;
        }
      }
      if (new Set(votes).size > 1) disagreements.push(row.token);
      const positive = hypothesis === true || hypothesis === 'cliente';
      if (votes.length !== reviews.length || new Set(votes).size !== 1) {
        if (positive) unresolvedAlerts.push(row.token);
        continue;
      }
      unanimous++;
      const actual = votes[0] === true || votes[0] === 'cliente';
      // A falta de previsão impede a conferência do acerto, mas uma intenção
      // confirmada pelo revisor ainda conta para medir o alcance do processo.
      if (!available) {
        if (actual) positiveWithoutPrediction.push(row.token);
        continue;
      }
      if (positive) { if (actual) tp++; else fp++; }
      else { if (actual) fn++; else tn++; }
    }
    const evaluated = tp + tn + fp + fn;
    const confirmedPositives = tp + fn + positiveWithoutPrediction.length;
    // Um alerta sem consenso exige conferência. Mantê-lo visível sem
    // declará-lo falso positivo nem inflar a precisão dos casos avaliáveis.
    const alerts = tp + fp + unresolvedAlerts.length;
    const result = {
      applicable, predicted, predictionCoverage: ratio(predicted, applicable),
      abstentions, unanimous, unanimityRate: ratio(unanimous, applicable), disagreements, comparablePairs, agreeingPairs,
      pairAgreement: ratio(agreeingPairs, comparablePairs),
      confirmedPositives, positiveWithoutPrediction,
      alerts, unresolvedAlerts, confirmedAlertShare: ratio(tp, alerts),
      positiveDetectionRate: ratio(tp, confirmedPositives),
      positiveDetectionRateLower95: lower95(tp, confirmedPositives),
      positiveDetectionRateUpper95: upper95(tp, confirmedPositives),
      precisionLower95: lower95(tp, tp + fp),
      precisionUpper95: upper95(tp, tp + fp),
      evaluated, tp, tn, fp, fn, precision: ratio(tp, tp + fp), accuracy: ratio(tp + tn, evaluated),
    };
    return {
      ...result,
      ...(task === 'intent' || task === 'request' || task === 'lead'
        ? { technicalStatus: technicalStatus(reviews.length, result) } : {}),
    };
  }
  const metrics = (rows: KeyCase[]) => ({
    n: rows.length,
    ...(ai ? { dialogue: measure(rows, 'dialogue') } : {}),
    ...(commercial ? { request: measure(rows, 'request'), lead: measure(rows, 'lead') } : {}),
    side: measure(rows, 'side'), pain: measure(rows, 'pain'), intent: measure(rows, 'intent'),
  });
  const breakdown = dimensions.map(dimension => {
    const groups = new Map<string | null, KeyCase[]>();
    for (const row of key.cases) {
      const value = row.strata[dimension];
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value)!.push(row);
    }
    return {
      dimension,
      groups: [...groups].map(([value, rows], i) => ({
        value: dimension === 'client' && value !== null ? 'C' + (i + 1) : value, ...metrics(rows),
      })),
    };
  });
  const { cases, ...sampling } = key;
  const judged = cases.flatMap(row => {
    const votes = reviews.map(r => r.get(row.token)!.intent);
    const actual = votes[0];
    return actual !== null && votes.every(v => v === actual) ? [{ actual, prediction: row.prediction }] : [];
  });
  const baseline = judged.filter(r => r.prediction.score != null && r.prediction.recurrence != null);
  const matched = baseline.filter(r => r.prediction.intent !== null && r.prediction.category != null);
  const byCategory = new Map<string, { n: number; positives: number }>();
  for (const { actual, prediction } of judged) {
    if (prediction.category == null) continue;
    const group = byCategory.get(prediction.category) ?? { n: 0, positives: 0 };
    group.n++;
    if (actual) group.positives++;
    byCategory.set(prediction.category, group);
  }
  const intentComparison = {
    baseline: { n: baseline.length, score: ranking(baseline, 'score'), recurrence: ranking(baseline, 'recurrence') },
    matched: {
      n: matched.length, score: ranking(matched, 'score'), recurrence: ranking(matched, 'recurrence'),
      qualification: ranking(matched, 'intent'),
    },
    categories: [...byCategory].map(([category, group]) => ({
      category, ...group, intentRate: ratio(group.positives, group.n),
    })),
    caution: ai
      ? 'Comparação entre leituras de IA sem validação humana. Não estima compra ou conversão.'
      : 'Análise descritiva da amostra. Não estima compra, conversão nem ganho na população.',
  };
  return {
    reviewKind: ai ? 'ai' : 'human',
    sampling, intentComparison, reviewers: reviews.length, preliminary: ai || reviews.length < 2,
    overall: metrics(cases), breakdown,
  };
}
