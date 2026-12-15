import React from "react";
import { Icon } from "./Icon";
import { Button } from "./Button";
import { useEnrichment } from "./enrichment/useEnrichment";
import { formatContentFormat, formatContentStatus } from "@/lib/presentation/labels";

// Formatos de conteúdo. `youtube`/`linkedin`/`blog` são valores legados que a
// migração 2026-08-28 converteu, mas seguem mapeados por segurança.
const P: Record<string, { icon: string; color: string }> = {
  artigo: { icon: "book-open", color: "var(--platform-artigo-icon)" },
  post: { icon: "message-square", color: "var(--platform-post-icon)" },
  carrossel: { icon: "layers", color: "var(--platform-carrossel-icon)" },
  roteiro: { icon: "clapperboard", color: "var(--platform-roteiro-icon)" },
  blog: { icon: "book-open", color: "var(--platform-artigo-icon)" },
  linkedin: { icon: "message-square", color: "var(--platform-post-icon)" },
  youtube: { icon: "clapperboard", color: "var(--platform-roteiro-icon)" },
};
export interface ContentCardProps {
  title?: string;
  /** Formato do conteúdo: artigo | post | carrossel | roteiro. */
  platform?: string;
  /** Variação livre dentro do formato (ex.: "LinkedIn"). */
  subtype?: string | null;
  theme?: string;
  outline?: string;
  mentionCount?: number;
  relevanceScore?: number;
  relevanceScale?: number | null;
  status?: string;
  createdAt?: string | null;
  editing?: boolean;
  onApprove?: React.MouseEventHandler<HTMLButtonElement>;
  onDiscard?: React.MouseEventHandler<HTMLButtonElement>;
  /** Slot de ação renderizado dentro do card (ex.: botão de projeto). */
  action?: React.ReactNode;
  /** Conteúdo complementar que deve permanecer dentro dos limites visuais do card. */
  footer?: React.ReactNode;
  sourceId?: string;
  enrichText?: string;
  /** Texto do artigo já gerado — abre dentro do modal, editável. */
  draft?: string | null;
  style?: React.CSSProperties;
  className?: string;
}

/** Content-suggestion card — compact summary and actions from app/conteudos. */
export function ContentCard({
  title,
  platform = "artigo",
  subtype,
  theme,
  outline,
  mentionCount = 0,
  relevanceScore = 0,
  relevanceScale,
  status = "sugerido",
  createdAt,
  editing = false,
  onApprove,
  onDiscard,
  action,
  footer,
  sourceId,
  enrichText,
  draft,
  style,
  className = "",
}: ContentCardProps) {
  const p = P[platform] || P.artigo;
  const sub = subtype?.trim();
  const relevance = relevanceScale === 1 || relevanceScale === 100
    ? `${Number((100 * relevanceScore / relevanceScale).toFixed(2))}%`
    : `${relevanceScore.toLocaleString("pt-BR")} (escala legada)`;
  const enrichment = useEnrichment();
  const interesting = enrichment && sourceId ? enrichment.isInteresting("content", sourceId) : false;
  const formattedDate = createdAt
    ? new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(createdAt))
    : "não informada";
  const handleCardClick = () => {
    if (!editing && enrichment && sourceId) {
      enrichment.openEnrichment("content", sourceId, {
        title: title ?? "",
        originalText: enrichText ?? theme ?? "",
        draft,
        outline,
        formatLabel: formatContentFormat(platform),
        subtypeLabel: sub || null,
        statusLabel: formatContentStatus(status),
      });
    }
  };
  let primaryAction: React.ReactNode = null;
  if (status === "sugerido" && onApprove) {
    primaryAction = (
      <Button disabled={editing} size="sm" icon="check" onClick={(event) => { event.stopPropagation(); onApprove(event); }}>
        Gerar rascunho
      </Button>
    );
  } else if (status === "rascunho" && onApprove) {
    primaryAction = (
      <Button disabled={editing} size="sm" variant="outline" onClick={(event) => { event.stopPropagation(); onApprove(event); }}>
        Enviar para revisão
      </Button>
    );
  } else if (status === "em_revisao" && onApprove) {
    primaryAction = (
      <Button disabled={editing} size="sm" icon="check" onClick={(event) => { event.stopPropagation(); onApprove(event); }}>
        Aprovar
      </Button>
    );
  } else if (status === "aprovado" && onApprove) {
    primaryAction = (
      <Button disabled={editing} size="sm" variant="outline" icon="check" onClick={(event) => { event.stopPropagation(); onApprove(event); }}>
        Marcar como publicado
      </Button>
    );
  }
  const canDiscard = Boolean(onDiscard) && !["descartado", "publicado"].includes(status);

  return (
    <div
      className={("ds-card pgm-content-card " + className).trim()}
      onClick={handleCardClick}
      style={{ display: "flex", flexDirection: "column", height: "100%", boxSizing: "border-box", cursor: sourceId ? "pointer" : undefined, ...style }}
    >
      <div className="pgm-content-card__meta">
        <div className="pgm-content-card__format">
          <Icon name={p.icon} size={20} color={p.color} />
          <span>
            {sub ? `${formatContentFormat(platform)} · ${sub}` : formatContentFormat(platform)}
          </span>
          {interesting ? <Icon name="star" size={14} color="var(--brand)" /> : null}
        </div>
        <span className="ds-badge ds-badge--compact" style={{ background: `var(--content-${status}-bg)`, color: `var(--content-${status}-fg)` }}>
          {formatContentStatus(status)}
        </span>
      </div>
      <h2 className="pgm-content-card__title">
        {enrichment && sourceId ? <button type="button" disabled={editing} onClick={(event) => { event.stopPropagation(); handleCardClick(); }} style={{ all: "unset", cursor: "pointer" }} className="pgm-card-title-button" aria-label={`Abrir conteúdo: ${title || "Sem título"}`}>{title}</button> : title}
      </h2>
      <p className="pgm-content-card__theme">{theme}</p>
      <div className="pgm-content-card__stats">
        <span>{mentionCount ? `${mentionCount} ${mentionCount === 1 ? "conversa com trecho" : "conversas com trechos"}` : "Sem trecho de origem"}</span>
        <span>Relevância: {relevance}</span>
        <span>Data: {formattedDate}</span>
      </div>
      {editing && <p role="status">Salve ou descarte a edição local antes de mudar a etapa.</p>}
      {primaryAction || action || canDiscard ? (
        <div className="pgm-content-card__actions">
          {primaryAction}
          {action}
          {canDiscard ? (
            <Button disabled={editing} size="sm" variant="ghost" icon="trash-2" onClick={(event) => { event.stopPropagation(); onDiscard?.(event); }}>
              Descartar
            </Button>
          ) : null}
        </div>
      ) : null}
      {footer ? (
        <div className="pgm-content-card__footer" onClick={(event) => event.stopPropagation()}>
          {footer}
        </div>
      ) : null}
    </div>
  );
}
