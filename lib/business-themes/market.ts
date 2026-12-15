/**
 * A busca externa só aceita termos públicos do catálogo. Nem o nome do tema
 * nem a justificativa da reunião são enviados aos fornecedores.
 */
export const MARKET_TERMS = [
  'gestão de terceiros',
  'segurança do trabalho',
  'cultura de segurança',
  'gestão de riscos ocupacionais',
  'programa de gerenciamento de riscos',
  'riscos psicossociais',
  'ergonomia',
  'saúde ocupacional',
  'liderança em segurança',
  'gestão ambiental',
  'equipamentos de proteção individual',
  'trabalho em altura',
  'espaços confinados',
  'segurança em máquinas e equipamentos',
  'segurança em instalações elétricas',
] as const;

export type MarketTerm = (typeof MARKET_TERMS)[number];

export function buildQuery(term: MarketTerm) {
  return `consultoria e treinamento em ${term} para empresas no Brasil`;
}

export function publicMarketSources(raw: unknown): Array<{ title: string; url: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 8).flatMap(source => {
    if (typeof source?.url !== 'string' || typeof source?.title !== 'string') return [];
    try {
      const url = new URL(source.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];
      return [{ url: url.href, title: source.title.trim() || url.hostname }];
    } catch {
      return [];
    }
  });
}

export function marketSummary(saturation: number, contentOnly: boolean, bigPlayers: number | null) {
  if (contentOnly) return 'Predomina conteúdo informativo. Confira as fontes.';
  switch (Math.round(saturation)) {
    case 0: return 'Nenhuma oferta encontrada nesta busca.';
    case 1: return 'Poucos fornecedores encontrados nesta busca.';
    case 2: return bigPlayers != null && bigPlayers > 0.5
      ? 'A amostra inclui ofertas dedicadas de grandes consultorias.'
      : 'A amostra inclui várias ofertas dedicadas.';
    default: return 'A amostra indica oferta consolidada.';
  }
}
