import { qualificationEnabled, qualificationSql, inPipelineSql } from '@/lib/qualification/query';
import { collectionSearch, collectionValues, foldedSearchSql } from '@/lib/collection-query';
import { opportunityHasEligibleSourceSql } from '@/lib/conversations/classification';

/** Mesmo recorte na lista, na contagem e nos agregados. Nunca inclui paginação. */
export function opportunityFilters(searchParams: URLSearchParams) {
  const status = searchParams.get('status');
  const types = collectionValues(searchParams, 'type');
  const filters: string[] = [opportunityHasEligibleSourceSql('o')];
  const values: unknown[] = [];

  // Colunas qualificadas com o alias o: o SELECT junta com as tabelas de tema,
  // e "status" sem prefixo ficaria ambíguo se elas ganharem a mesma coluna.
  if (types.length) {
    values.push(types);
    filters.push(`o.type = ANY($${values.length}::text[])`);
  }
  const search = searchParams.get('search')?.trim();
  if (search) {
    values.push(collectionSearch(search));
    filters.push(`(${foldedSearchSql('o.title')} LIKE $${values.length} OR ${foldedSearchSql('o.pain')} LIKE $${values.length})`);
  }
  const attribution = searchParams.get('attribution');
  if (qualificationEnabled() && attribution && ['marcado', 'inferido', 'ausente', 'pendente'].includes(attribution)) {
    values.push(attribution);
    filters.push(`COALESCE(${qualificationSql()}->>'attribution', 'pendente') = $${values.length}`);
  }
  if (qualificationEnabled() && attribution === 'proposta') {
    // Recorte de acompanhamento, inclusive se G2 não for conclusivo.
    filters.push(`(${qualificationSql()}->>'proposalMention') = 'true'`);
  } else if (qualificationEnabled()) {
    const guard = inPipelineSql('o');
    filters.push(attribution === 'exposicao' ? `NOT (${guard})` : guard);
  }
  const minScore = Number(searchParams.get('minScore') ?? 0);
  if (!qualificationEnabled() && Number.isFinite(minScore) && minScore > 0) {
    values.push(minScore);
    filters.push(`o.score >= $${values.length}`);
  }
  if (searchParams.get('interesting') === 'true') {
    filters.push("EXISTS (SELECT 1 FROM app_idea_enrichment e WHERE e.source_type = 'opportunity' AND e.source_id::text = o.id::text AND e.interesting = true)");
  }
  const baseWhere = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const baseValues = [...values];
  if (status) {
    values.push(status);
    filters.push(`o.status = $${values.length}`);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

  return { baseWhere, baseValues, where, values };
}
