"use client";

import { qualificationLabel, type QualificationSummary } from "@/lib/qualification/presentation";
import { useMemo, useState } from "react";
import { ThemeMarket } from "@/components/ds/ThemeMarket";
import type { MarketTerm } from "@/lib/business-themes/market";
import { Icon } from "@/components/ds/Icon";
import { Button } from "@/components/ds/Button";
import { formatOpportunityType } from "@/lib/presentation/labels";

/**
 * Visão "Por tema": a leitura que a lista de cards não dá.
 *
 * Vinte negócios numa grade parecem vinte decisões. Agrupados, viram cinco ou
 * seis assuntos, e aí a pergunta muda de "qual card é bom?" para "qual assunto
 * o mercado repete?". O critério é recorrência — quantas conversas distintas
 * tocaram no tema — cruzada com o score dos negócios que ele contém.
 */

export interface ThemeBoardItem {
  id: string;
  title: string;
  score: number;
  qualification?: QualificationSummary | null;
  type: string;
  priority?: string | null;
  themeId?: string | null;
}

export interface ThemeBoardTheme {
  id: string;
  name: string;
  rationale: string | null;
  updatedAt: string;
  opportunityIds: string[];
  conversationCount: number;
  conversationTitles: string[];
  /** Decisão do operador: ativo | priorizado | arquivado. */
  status?: string;
  /** Conversa mais antiga do tema — desde quando o assunto aparece. */
  firstSeenAt?: string | null;
  /** Conversa mais recente — é o que diz se o assunto esfriou. */
  lastSeenAt?: string | null;
  /** Leitura de mercado: 0 sem oferta na amostra … 3 consolidado. Null = não medido. */
  marketSaturation?: number | null;
  /** Probabilidade de haver grande consultoria entre os fornecedores. */
  marketBigPlayers?: number | null;
  /** A busca achou conteúdo, não ofertas — a leitura pede conferência. */
  marketContentOnly?: boolean | null;
  marketScannedAt?: string | null;
  marketConfidence?: number | null;
  marketQuery?: string | null;
  marketSources?: Array<{ title: string; url: string }>;
}

export interface ThemeBoardProps {
  themes: ThemeBoardTheme[];
  /** Todos os negócios da página; o board casa por id. */
  items: ThemeBoardItem[];
  /** Negócios ainda sem tema — motivo para reagrupar. */
  ungrouped: number;
  regrouping?: boolean;
  onRegroup: () => void;
  onScan?: (id: string, term: MarketTerm) => Promise<void>;
  hasActive?: boolean;
  /** Refaz todos os temas do zero. Sem isto, só o encaixe incremental aparece. */
  onRegroupFull?: () => void;
  onSetPriority: (id: string, priority: string | null) => void;
  onOpenItem?: (id: string) => void;
  /** Marca o tema como priorizado/ativo. Sem isto o seletor não aparece. */
  onSetThemeStatus?: (id: string, status: string) => void;
  loading?: boolean;
}

/**
 * "desde jun/2026 · última menção em 14/09".
 *
 * É o que responde "isto está crescendo ou esfriando?" — a pergunta que decide
 * perseguir um tema. Sem isso o card mostra recorrência sem dizer se ela é de
 * agora ou de seis meses atrás.
 */
export function formatThemeWindow(
  firstSeenAt?: string | null,
  lastSeenAt?: string | null
): string | null {
  const parse = (v?: string | null) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const first = parse(firstSeenAt);
  const last = parse(lastSeenAt);
  if (!first && !last) return null;

  const mes = (d: Date) =>
    d.toLocaleDateString("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" });
  const dia = (d: Date) =>
    d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });

  if (first && last) {
    // Mesmo dia: uma janela de um dia só não é "de X até Y".
    if (first.getTime() === last.getTime()) return `em ${dia(last)}`;
    return `desde ${mes(first)} · última menção em ${dia(last)}`;
  }
  return last ? `última menção em ${dia(last)}` : `desde ${mes(first!)}`;
}

/** As três marcas, na ordem em que aparecem no seletor. */
const PRIORITIES: Array<{ value: string; label: string; short: string }> = [
  { value: "alta", label: "Prioridade alta", short: "Alta" },
  { value: "media", label: "Prioridade média", short: "Média" },
  { value: "baixa", label: "Prioridade baixa", short: "Baixa" },
];

const PRIORITY_STYLE: Record<string, { bg: string; fg: string }> = {
  alta: { bg: "var(--opp-qualificada-bg)", fg: "var(--opp-qualificada-fg)" },
  media: { bg: "var(--opp-analise-bg)", fg: "var(--opp-analise-fg)" },
  baixa: { bg: "var(--opp-descartada-bg)", fg: "var(--opp-descartada-fg)" },
};

// A API ordena todos os membros elegíveis antes de aplicar o limite de página.
// A UI apenas resolve os títulos dos negócios na página atual.
export function pageThemes(themes: ThemeBoardTheme[], items: ThemeBoardItem[]) {
  const byId = new Map(items.map(i => [i.id, i]));
  return themes.map(theme => ({
    theme,
    members: theme.opportunityIds.map(id => byId.get(id)).filter((i): i is ThemeBoardItem => Boolean(i)),
  }));
}

export function ThemeBoard({
  themes,
  items,
  ungrouped,
  regrouping = false,
  onRegroup,
  onRegroupFull,
  onScan,
  hasActive = themes.length > 0,
  onSetPriority,
  onOpenItem,
  onSetThemeStatus,
  loading = false,
}: ThemeBoardProps) {
  const [openSources, setOpenSources] = useState<string | null>(null);

  const ranked = useMemo(() => pageThemes(themes, items), [themes, items]);

  if (loading) {
    return (
      <div style={{ display: "grid", gap: 12 }}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="ds-skeleton" style={{ height: 132, borderRadius: 6 }} />
        ))}
      </div>
    );
  }

  if (!themes.length && !ungrouped) return null;

  if (!themes.length && !hasActive) {
    return (
      <div
        className="ds-card"
        style={{ display: "grid", gap: 12, justifyItems: "start", padding: 24 }}
      >
        <span style={{ font: "600 16px/24px var(--fontFamily)" }}>
          Há negócios sem tema no acervo
        </span>
        <span
          style={{
            font: "400 14px/22px var(--font-sans)",
            color: "var(--color-muted-foreground)",
            maxWidth: 560,
          }}
        >
          O agrupamento lê os títulos dos negócios e junta os que falam do mesmo assunto.
          Ele usa IA e roda só quando você pedir.
        </span>
        <Button variant="primary" onClick={onRegroupFull ?? onRegroup} disabled={regrouping}>
          {regrouping ? "Agrupando…" : "Formar temas com IA"}
        </Button>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <p style={{ margin: 0, color: "var(--color-muted-foreground)", fontSize: 13 }}>
        Temas priorizados aparecem primeiro. Em seguida conta o número de conversas distintas
        {items[0]?.qualification === undefined ? " multiplicado pelo score médio dos negócios elegíveis." : " nos filtros selecionados."}
      </p>
      {ungrouped > 0 ? (
        <div
          role="status"
          className="ds-card"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 12,
            padding: "12px 16px",
          }}
        >
          <span style={{ font: "400 14px/22px var(--font-sans)" }}>
            {ungrouped === 1
              ? "1 negócio do acervo está sem tema."
              : `${ungrouped} negócios do acervo estão sem tema.`}
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginLeft: "auto" }}>
            <Button variant="outline" onClick={onRegroup} disabled={regrouping}>
              {regrouping ? "Encaixando…" : "Encaixar nos temas"}
            </Button>
            {/* Refazer tudo relê o acervo inteiro e pode renomear temas: é a
                saída quando o encaixe não resolve, não a ação do dia a dia. */}
            {onRegroupFull ? (
              <Button variant="ghost" onClick={onRegroupFull} disabled={regrouping}>
                Reagrupar temas sem decisões
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {!ungrouped && onRegroupFull ? (
        <div><Button variant="outline" onClick={onRegroupFull} disabled={regrouping}>
          Reagrupar temas sem decisões
        </Button></div>
      ) : null}
      {ranked.map(({ theme, members }) => {
        const sourcesOpen = openSources === theme.id;
        // `opportunityIds` vem do servidor com TODOS os negócios do tema;
        // `members` só tem os que estão na página aberta.
        const totalMembers = theme.opportunityIds.length;
        const janela = formatThemeWindow(theme.firstSeenAt, theme.lastSeenAt);

        return (
          <section
            key={theme.id}
            className="ds-card"
            style={{ display: "grid", gap: 12, padding: 20 }}
          >
            <header style={{ display: "grid", gap: 4 }}>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 8 }}>
                <h3 style={{ font: "600 18px/26px var(--fontFamily)" }}>{theme.name}</h3>
                <span
                  className="ds-badge ds-badge--compact"
                  style={{ background: "var(--opp-consultoria-bg)", color: "var(--opp-consultoria-fg)" }}
                >
                  {theme.conversationCount === 1
                    ? "1 conversa"
                    : `${theme.conversationCount} conversas`}
                </span>
                <span
                  style={{
                    font: "500 12px/20px var(--font-sans)",
                    color: "var(--color-muted-foreground)",
                  }}
                >
                  {/* Conta os negócios DO TEMA, não os que caíram nesta página:
                      `members` só tem os itens paginados, e o card dizia
                      "2 negócios" num tema de 48. */}
                  {totalMembers === 1 ? "1 negócio" : `${totalMembers} negócios`}
                </span>
                {janela ? (
                  <span
                    style={{
                      font: "400 12px/20px var(--font-sans)",
                      color: "var(--color-muted-foreground)",
                    }}
                  >
                    Histórico do tema · {janela}
                  </span>
                ) : null}
                {onSetThemeStatus ? (
                  <ThemeStatusSelect
                    value={theme.status ?? "ativo"}
                    onChange={(s) => onSetThemeStatus(theme.id, s)}
                  />
                ) : null}
              </div>
              {theme.rationale ? (
                <p
                  style={{
                    font: "400 14px/22px var(--font-sans)",
                    color: "var(--color-muted-foreground)",
                    maxWidth: 720,
                  }}
                >
                  {theme.rationale}
                </p>
              ) : null}
            </header>
            <ThemeMarket theme={theme} onScan={onScan} />

            <ul style={{ display: "grid", gap: 8, listStyle: "none", margin: 0, padding: 0 }}>
              {members.map((m) => (
                <li
                  key={m.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 8,
                    paddingBottom: 8,
                    borderBottom: "1px solid var(--color-border)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onOpenItem?.(m.id)}
                    style={{
                      font: "500 14px/22px var(--font-sans)",
                      textAlign: "left",
                      background: "none",
                      border: "none",
                      padding: 0,
                      cursor: onOpenItem ? "pointer" : "default",
                      color: "inherit",
                      minWidth: 0,
                      flex: "1 1 240px",
                    }}
                  >
                    {m.title}
                  </button>
                  <span
                    className="ds-badge ds-badge--compact"
                    style={{ background: `var(--opp-${m.type}-bg)`, color: `var(--opp-${m.type}-fg)` }}
                  >
                    {formatOpportunityType(m.type)}
                  </span>
                  <span
                    style={{
                      font: "500 12px/20px var(--font-sans)",
                      color: "var(--color-muted-foreground)",
                      maxWidth: 200,
                      textAlign: "right",
                    }}
                  >
                    {m.qualification === undefined ? `Score ${Math.round(m.score)}%` : qualificationLabel(m.qualification)}
                  </span>
                  <PrioritySelect
                    value={m.priority ?? null}
                    onChange={(p) => onSetPriority(m.id, p)}
                  />
                </li>
              ))}
            </ul>

            {/* Sem isto o card parece incompleto sem explicar por quê: a lista
                mostra os negócios da página aberta, o contador mostra o tema. */}
            {totalMembers > members.length ? (
              <p
                style={{
                  font: "400 12px/20px var(--font-sans)",
                  color: "var(--color-muted-foreground)",
                  margin: 0,
                }}
              >
                Mostrando {members.length} de {totalMembers} — os demais estão nas outras páginas.
              </p>
            ) : null}

            {/* Prova de origem: de onde o tema veio, sem abrir card nenhum. */}
            <div>
              <button
                type="button"
                onClick={() => setOpenSources(sourcesOpen ? null : theme.id)}
                aria-expanded={sourcesOpen}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  font: "500 13px/20px var(--font-sans)",
                  color: "var(--color-muted-foreground)",
                  background: "none",
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                }}
              >
                <Icon name={sourcesOpen ? "chevron-up" : "chevron-down"} size={14} />
                {sourcesOpen ? "Ocultar as conversas" : "Ver as conversas que sustentam o tema"}
              </button>
              {sourcesOpen ? (
                <ul
                  style={{
                    display: "grid",
                    gap: 4,
                    listStyle: "none",
                    margin: "8px 0 0",
                    padding: 0,
                  }}
                >
                  {theme.conversationTitles.map((title, i) => (
                    <li
                      key={`${theme.id}-${i}`}
                      style={{
                        font: "400 13px/20px var(--font-sans)",
                        color: "var(--color-muted-foreground)",
                      }}
                    >
                      · {title}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * Prioridade do TEMA — o que o operador decidiu sobre o assunto.
 *
 * Diferente da prioridade do negócio: aqui a decisão é "vale perseguir este
 * assunto?". Sobrevive ao reagrupamento porque o tema agora é permanente
 * (UPSERT por slug); antes o próximo reagrupamento apagava a marca junto com o
 * registro, e marcar prioridade não fazia sentido.
 */
function ThemeStatusSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (status: string) => void;
}) {
  const priorizado = value === "priorizado";
  return (
    <label style={{ display: "inline-flex", alignItems: "center" }}>
      <span
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        Situação do tema
      </span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          font: "500 12px/20px var(--font-sans)",
          padding: "2px 8px",
          borderRadius: 999,
          border: "1px solid var(--color-border)",
          background: priorizado ? "var(--opp-qualificada-bg)" : "transparent",
          color: priorizado ? "var(--opp-qualificada-fg)" : "var(--color-muted-foreground)",
          cursor: "pointer",
        }}
      >
        <option value="ativo">Acompanhando</option>
        <option value="priorizado">Perseguir</option>
        <option value="arquivado">Arquivar</option>
      </select>
    </label>
  );
}

/** Marca de prioridade — decisão do usuário, não da IA. */
function PrioritySelect({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (priority: string | null) => void;
}) {
  const style = value ? PRIORITY_STYLE[value] : null;
  return (
    <label style={{ display: "inline-flex", alignItems: "center" }}>
      {/* O projeto não tem classe utilitária de leitor de tela; o recorte de 1px
          é a forma padrão de rotular sem ocupar espaço na linha. */}
      <span
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
        }}
      >
        Prioridade
      </span>
      <select
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        style={{
          font: "500 12px/20px var(--font-sans)",
          padding: "2px 8px",
          borderRadius: 999,
          border: "1px solid var(--color-border)",
          background: style ? style.bg : "transparent",
          color: style ? style.fg : "var(--color-muted-foreground)",
          cursor: "pointer",
        }}
      >
        <option value="">Sem prioridade</option>
        {PRIORITIES.map((p) => (
          <option key={p.value} value={p.value}>
            {p.short}
          </option>
        ))}
      </select>
    </label>
  );
}
