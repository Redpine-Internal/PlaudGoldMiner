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
