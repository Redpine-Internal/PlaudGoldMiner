import { pool } from '@/lib/db';
import { classifySpeakerSides, parseSpeakers } from '@/lib/ai/services/speaker-side';
import { readSpeakerSides, SPEAKER_SIDES_VERSION } from '@/lib/conversations/speaker-sides-store';
import { qualificationSource } from '@/lib/qualification/query';
import type { Qualification, QualificationInput } from '@/lib/qualification/engine';
import { qualify } from '@/lib/qualification/judge';

type StoredEvidence = Omit<Qualification, 'answers' | 'category' | 'attribution'> & {
  spans: Record<string, [number, number]>;
};
type Source = {
  title: string; pain: string; transcription: string; excerpt: string | null; id: string; source_title: string;
  revision: string; sides: unknown; verified: boolean;
  category: string; attribution: Qualification['attribution']; evidence: StoredEvidence | null;
};

export async function loadSource(id: string) {
  const { rows } = await pool.query<Source>(`
    SELECT o.title, o.pain, s.id, s.title AS source_title, s.transcription, s.excerpt, s.sides,
           s.revision, s.verified, q.category, q.attribution, q.evidence
      FROM app_opportunities o CROSS JOIN LATERAL (${qualificationSource('o')}) s
      LEFT JOIN app_opportunity_qualifications q ON q.opportunity_id=o.id AND q.revision=s.revision
     WHERE o.id=$1`, [id]);
  return rows[0];
}

export function publicSource(s: Source) {
  const { spans, proposalSpan, ...flags } = s.evidence ?? { spans: {}, proposalSpan: undefined };
  const answers = Object.fromEntries(Object.entries(spans).map(([key, [start, end]]) =>
    [key, s.transcription.slice(start, end)]));
  return {
    meetingId: s.id, sourceTitle: s.source_title, revision: s.revision,
    result: s.evidence ? {
      category: s.category, attribution: s.attribution, ...flags, answers,
      ...(proposalSpan ? { proposalExcerpt: s.transcription.slice(...proposalSpan) } : {}),
    } : null,
  };
}

async function currentSides(s: Source): Promise<QualificationInput['sides']> {
  const stored = readSpeakerSides({ speaker_sides: s.sides });
  const speakers = parseSpeakers(s.transcription);
  if (s.verified && stored?.v === SPEAKER_SIDES_VERSION &&
      speakers.every(speaker => stored.sides.some(side => side.label === speaker.label))) {
    // O motor recalcula a cobertura na fonte verificada. Um pedido local
    // pode vir de um cliente identificado mesmo se a cobertura global for baixa.
    return Object.fromEntries(stored.sides.map(v => [v.label, v.side]));
  }
  // Legado sem revisão. Reavaliar apenas a fonte escolhida, sem sobrescrever
  // metadados da conversa, que são mantidos pelo processamento da ingestão.
  if (speakers.length < 2) return {};
  const fresh = await classifySpeakerSides(speakers);
  if (!fresh.success) throw new Error('Falantes indisponíveis.');
  return Object.fromEntries(fresh.sides.map(v => [v.label, v.side]));
}

export async function evaluate(s: Source) {
  return qualify({ title: s.title, pain: s.pain, transcription: s.transcription, excerpt: s.excerpt, sides: await currentSides(s) });
}

// Nunca manter uma conexão aberta durante o julgamento. Comparar a revisão de
// novo no próprio INSERT e guardar só os intervalos UTF-16 no texto original.
export async function persist(id: string, s: Source, result: Qualification) {
  const { answers, category, attribution, ...flags } = result;
  const spans: StoredEvidence['spans'] = {};
  for (const [key, value] of Object.entries(answers)) {
    if (!value) continue;
    const start = s.transcription.indexOf(value);
    if (start < 0) throw new Error('Evidência inválida.');
    spans[key] = [start, start + value.length];
  }
  await pool.query(`INSERT INTO app_opportunity_qualifications AS q
      (opportunity_id, meeting_id, revision, category, attribution, evidence)
    SELECT o.id, src.id, src.revision, $3, $4, $5::jsonb
      FROM app_opportunities o CROSS JOIN LATERAL (${qualificationSource('o')}) src
     WHERE o.id=$1 AND src.revision=$2
    ON CONFLICT (opportunity_id) DO UPDATE SET meeting_id=excluded.meeting_id,
      revision=excluded.revision, category=excluded.category, attribution=excluded.attribution,
      evidence=excluded.evidence, evaluated_at=now()
    WHERE q.revision IS DISTINCT FROM excluded.revision`,
  [id, s.revision, category, attribution, JSON.stringify({ ...flags, spans })]);
  const current = await loadSource(id);
  return current?.revision === s.revision && current.evidence ? publicSource(current) : null;
}
