import { z } from 'zod';
import { localizarTrechoLiteral } from '@/lib/ai/excerpt-provenance';
import { analyze } from '@/lib/human-review';
import { screenConversation } from '@/lib/qualification/engine';

const token = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const packet = z.strictObject({
  batch: token, cases: z.array(z.strictObject({ token, context: z.string().trim().min(1) })).min(1),
});
const extraction = z.strictObject({
  batch: token,
  items: z.array(z.strictObject({
    token, kind: z.enum(['pedido', 'negociacao']), quote: z.string().trim().min(1),
    motivo: z.string().optional(),
  })),
});
const ballot = z.strictObject({
  batch: token,
  reviewer: token.max(32).min(2),
  labels: z.array(z.strictObject({ token, request: z.boolean().nullable(), lead: z.boolean().nullable() })),
});

// A mesma população nas duas leituras, inclusive quando faltou evidência.
// O relatório não devolve o conteúdo das falas, os motivos ou os IDs da origem.
export function compareTriage(input: unknown, output: unknown, reviews: unknown[]) {
  const { batch, cases } = packet.parse(input);
  const extracted = extraction.parse(output);
  const tokens = new Set(cases.map(c => c.token));
  if (tokens.size !== cases.length || extracted.batch !== batch) throw new Error('Lote inválido ou repetido.');
  const anchors = new Map(extracted.items.map(a => [a.token, a]));
  if (anchors.size !== extracted.items.length || extracted.items.some(a => !tokens.has(a.token)))
    throw new Error('Evidência duplicada ou de outro caso.');
  const votes = reviews.map(raw => {
    const b = ballot.parse(raw);
    if (b.labels.some(l => l.request && l.lead !== true)) throw new Error('Pedido exige negociação no mesmo caso.');
    return { ...b, version: 1, reviewKind: 'ai', labels: b.labels.map(l => ({
      ...l, side: null, dialogue: null, pain: null, intent: null,
    })) };
  });
  const rejected: string[] = [];
  const population = cases.map(({ token, context }) => {
    const anchor = anchors.get(token);
    const valid = anchor && anchor.quote.length <= 600 &&
      (anchor.quote.match(/\p{L}+/gu)?.length ?? 0) >= 2 && localizarTrechoLiteral(anchor.quote, context);
    if (anchor && !valid) rejected.push(token);
    const cue = screenConversation(context);
    return {
      token,
      lexical: { request: cue?.cue === 'pedido', lead: !!cue },
      contextual: { request: !!valid && anchor?.kind === 'pedido', lead: !!valid },
    };
  });
  function score(field: 'lexical' | 'contextual') {
    const rows = population.map(row => ({
      token: row.token, id: row.token, meetingId: row.token, hasSpeaker: false, hasIntent: false,
      strata: { type: 'recorte', duration: 'desconhecida', hybrid: 'desconhecido', client: null, month: null },
      prediction: { side: null, pain: null, intent: null, ...row[field] },
    }));
    const result = analyze({ version: 1, batch, seed: 'triagem', cutoff: null,
      requested: rows.length, candidates: rows.length, eligibleMeetings: rows.length, cases: rows }, votes);
    return { request: result.overall.request, lead: result.overall.lead };
  }
  return { preliminary: true, batch, cases: cases.length, reviewers: votes.length, rejected,
    lexical: score('lexical'), contextual: score('contextual') };
}

// Uma revisão só dos alertas permite medir o que chegou à fila e o que
// ficaria fora do cadastro. Não revela quantas vendas ou demandas faltaram.
const inventory = z.strictObject({
  batch: token,
  cases: z.array(z.strictObject({
    token, meetingId: token, revision: z.string().regex(/^[0-9a-f]{64}$/),
    linked: z.boolean(), primary: z.boolean(), kind: z.enum(['pedido', 'mencao']).nullable(),
  })).min(1),
});

export function auditScreenedAlerts(input: unknown, reviews: unknown[]) {
  const { batch, cases } = inventory.parse(input);
  for (const field of ['token', 'meetingId', 'revision'] as const) {
    if (new Set(cases.map(row => row[field])).size !== cases.length)
      throw new Error('Reunião, código ou transcrição repetida.');
  }
  if (cases.some(row => row.primary && !row.linked)) throw new Error('Fonte principal sem vínculo.');
  const alerts = cases.filter(row => row.kind !== null);
  if (reviews.length < 2) throw new Error('Forneça pelo menos duas leituras independentes.');
  const reviewers = new Set<string>();
  const votes = reviews.map(raw => {
    const b = ballot.parse(raw);
    const name = b.reviewer.toLowerCase();
    if (reviewers.has(name) || b.batch !== batch) throw new Error('Revisor repetido ou lote incompatível.');
    reviewers.add(name);
    const labels = new Map(b.labels.map(l => [l.token, l]));
    if (labels.size !== alerts.length || labels.size !== b.labels.length || alerts.some(row => !labels.has(row.token)))
      throw new Error('Cada alerta exige exatamente um voto por revisor.');
    if (b.labels.some(l => l.request && l.lead !== true)) throw new Error('Pedido exige negociação no mesmo caso.');
    return labels;
  });

  function summarize(rows: typeof alerts) {
    function measure(field: 'request' | 'lead') {
      const agreed = (value: boolean) => rows.filter(row =>
        votes.every(v => v.get(row.token)![field] === value)).length;
      const confirmed = agreed(true);
      const rejected = agreed(false);
      return {
        confirmed, rejected, unresolved: rows.length - confirmed - rejected,
        confirmedAlertShare: rows.length ? confirmed / rows.length : null,
      };
    }
    return { alerts: rows.length, request: measure('request'), lead: measure('lead') };
  }

  return {
    preliminary: true, batch, reviewers: reviewers.size, meetings: cases.length,
    unreviewed: cases.length - alerts.length,
    overall: summarize(alerts),
    requests: summarize(alerts.filter(row => row.kind === 'pedido')),
    mentions: summarize(alerts.filter(row => row.kind === 'mencao')),
    unlinked: summarize(alerts.filter(row => !row.linked)),
    secondaryOnly: summarize(alerts.filter(row => row.linked && !row.primary)),
    primary: summarize(alerts.filter(row => row.primary)),
  };
}
