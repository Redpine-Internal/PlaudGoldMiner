import { CATEGORY_LABELS, type Qualification } from '@/lib/qualification/engine';

export type QualificationSummary = Pick<Qualification, 'category' | 'attribution'> & { meetingId: string };

const labels = { marcado: 'falante marcado', inferido: 'falante inferido', ausente: 'atribuição ausente' };

export function qualificationLabel(value: QualificationSummary | null) {
  if (!value) return 'Aguardando avaliação';
  if (value.category === 'sem_atribuicao') return 'Sem atribuição de falante';
  return `${CATEGORY_LABELS[value.category] ?? 'Sem categoria'} · ${labels[value.attribution]}`;
}
