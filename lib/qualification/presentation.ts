import { CATEGORY_LABELS, type Qualification } from '@/lib/qualification/engine';

export type QualificationSummary = Pick<Qualification, 'category' | 'attribution'> & { meetingId: string; proposalMention?: boolean; request?: boolean; requestLinked?: boolean };

const labels = { marcado: 'falante marcado', inferido: 'falante inferido', ausente: 'atribuição ausente' };

export function qualificationLabel(value: QualificationSummary | null) {
  if (!value) return 'Aguardando avaliação';
  const cue = value.request
    ? value.requestLinked ? 'Pedido ligado à demanda' : 'Pedido na conversa, vínculo a confirmar'
    : value.proposalMention ? 'Negociação a conferir' : null;
  const category = CATEGORY_LABELS[value.category] ?? 'Sem categoria';
  return [cue, category, value.category === 'sem_atribuicao' ? null : labels[value.attribution]]
    .filter(Boolean).join(' · ');
}
