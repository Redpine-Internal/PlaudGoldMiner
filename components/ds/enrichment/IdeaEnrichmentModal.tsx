"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QualificationPanel } from "@/components/ds/enrichment/qualification-panel";
import { useSWRConfig } from "swr";
import { fetchJson } from "@/lib/http";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds/Button";
import { Icon } from "@/components/ds/Icon";
import type { EnrichmentSourceType, IdeaData } from "@/components/ds/enrichment/useEnrichment";
import { createEnrichmentAutosave } from "@/components/ds/enrichment/enrichment-autosave";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { formatCalendarDate } from "@/lib/presentation/calendar-date";

interface ReferenceItem {
  id: string;
  kind: "link" | "image";
  title: string | null;
  url: string;
  state: "ready" | "pending" | "removing";
}

// Conversa que originou a ideia (novo negócio ou conteúdo), com o trecho que a
// justifica.
interface IdeaSource {
  id: string;
  conversationId: string | null;
  conversationTitle: string | null;
  conversationDate: string | null;
  excerpt: string | null;
  /** `true` só quando o trecho é fala transcrita — o que autoriza as aspas. */
  fromTranscription?: boolean;
  speaker?: string;
  inferredSide?: string;
}

interface Article {
  draft: string | null;
  version: number;
  status: string;
}

interface EnrichmentData {
  version: number;
  id: string;
  interesting: boolean;
  notes: string | null;
  textOverride: string | null;
  references: ReferenceItem[];
}

interface Props {
  sourceType: EnrichmentSourceType;
  sourceId: string;
  idea: IdeaData;
  onClose: () => void;
  onSaved: () => void;
  /** Avisa o provider da ideia recém-gerada, para não regerar ao reabrir. */
  onIdeaGenerated?: (sourceId: string, generated: string) => void;
}

const ALLOWED_IMG = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_BYTES = 5 * 1024 * 1024;

const panel: React.CSSProperties = {
  padding: "12px 14px",
  background: "color-mix(in srgb, var(--background) 45%, var(--backgroundContainer))",
  borderRadius: 6,
  flexShrink: 0,
};

/**
 * O roteiro é gravado como JSON ({ angle, points[] }) pelo gerador, mas linhas
 * antigas podem trazer texto puro — os dois casos precisam renderizar.
 */
function parseOutline(outline?: string | null): { angle: string; points: string[]; text: string } | null {
  if (!outline?.trim()) return null;
  try {
    const o = JSON.parse(outline);
    if (o && typeof o === "object" && (Array.isArray(o.points) || typeof o.angle === "string")) {
      return {
        angle: typeof o.angle === "string" ? o.angle : "",
        points: Array.isArray(o.points) ? o.points.map(String) : [],
        text: "",
      };
    }
  } catch {
    // Não é JSON — cai no texto puro.
  }
  return { angle: "", points: [], text: outline };
}

/** Ficha do conteúdo: formato, status, tema e roteiro. */
function ContentDetails({ idea }: { idea: IdeaData }) {
  const outline = parseOutline(idea.outline);
  const chips = [idea.formatLabel, idea.subtypeLabel, idea.statusLabel].filter(Boolean) as string[];
  const theme = idea.originalText.trim();
  if (!chips.length && !theme && !outline) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {chips.length ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {chips.map((c) => (
            <span key={c} className="ds-badge ds-badge--compact">
              {c}
            </span>
          ))}
        </div>
      ) : null}
      {theme ? (
        <div style={panel}>
          <span className="ds-label" style={{ display: "block", marginBottom: 4 }}>Tema</span>
          <p style={{ margin: 0, font: "400 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>{theme}</p>
        </div>
      ) : null}
      {outline ? (
        <div style={panel}>
          <span className="ds-label" style={{ display: "block", marginBottom: 4 }}>Estrutura</span>
          {outline.angle ? (
            <p style={{ margin: "0 0 6px", font: "italic 400 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>
              {outline.angle}
            </p>
          ) : null}
          {outline.points.length ? (
            <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 2, font: "400 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>
              {outline.points.map((pt, i) => (
                <li key={i}>{pt}</li>
              ))}
            </ul>
          ) : outline.text ? (
            <p style={{ margin: 0, font: "400 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>{outline.text}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function IdeaEnrichmentModal(props: Props) {
  return <EnrichmentEditor key={`${props.sourceType}:${props.sourceId}`} {...props} />;
}

function EnrichmentEditor({ sourceType, sourceId, idea, onClose, onSaved, onIdeaGenerated }: Props) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [sourcesFailed, setSourcesFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [sourcesAttempt, setSourcesAttempt] = useState(0);
  const [legacyText, setLegacyText] = useState<string | null>(null);
  const [protectedDraft, setProtectedDraft] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  const article = useRef<Article | null>(null);
  const { mutate } = useSWRConfig();
  const [error, setError] = useState<string | null>(null);
  const [interesting, setInteresting] = useState(false);
  const [notes, setNotes] = useState("");
  const [text, setText] = useState("");
  const [textEdited, setTextEdited] = useState(false);
  const [generatingIdea, setGeneratingIdea] = useState(false);
  const [refs, setRefs] = useState<ReferenceItem[]>([]);
  const [sources, setSources] = useState<IdeaSource[]>([]);
  const sourceConversationCount = new Set(sources.flatMap((source) => source.conversationId ? [source.conversationId] : [])).size;
  const [linkTitle, setLinkTitle] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [marking, setMarking] = useState(false);

  const put = useCallback(async (patch: Record<string, unknown>) => {
    const next = { ...patch };
    if (sourceType === "content" && typeof next.textOverride === "string") {
      const current = article.current;
      if (!current) throw new Error("Carregue o conteúdo antes de editar.");
      if (next.textOverride !== current.draft) {
        const response = await fetchJson<{ data: Article }>(`/api/contents/${encodeURIComponent(sourceId)}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ draft: next.textOverride, expectedVersion: current.version, newDraft: true }),
        });
        article.current = response.data;
        void mutate(key => typeof key === "string" && key.startsWith("/api/contents?"));
      }
      delete next.textOverride;
    }
    if (Object.keys(next).length) {
      const result = await fetchJson<{ data: EnrichmentData }>("/api/enrichment", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceType, sourceId, expectedVersion: version.current, ...next }),
      });
      if ("notes" in next || "textOverride" in next) version.current = result.data.version;
    }
    setSaveFailed(false);
    setError(null);
    onSaved();
  }, [sourceType, sourceId, onSaved, mutate]);

  const reportSaveError = useCallback((err: unknown) => {
    setSaveFailed(true);
    setError(err instanceof Error ? err.message : "Falha ao salvar. Verifique a conexão.");
  }, []);
  const autosave = useMemo(
    () => createEnrichmentAutosave((patch) => put({ ...patch }), reportSaveError),
    [put, reportSaveError],
  );

  // A fila pertence a esta ideia. Ao alternar ou desmontar, salva na origem antiga.
  useEffect(() => () => { void autosave.flush().catch(reportSaveError); }, [autosave, reportSaveError]);

  // Carrega o enriquecimento existente ao abrir. Para oportunidades sem
  // override e sem ideia cacheada, dispara a geração da ideia via IA — o modal
  // já renderiza (loading=false) enquanto a caixa mostra "gerando".
  useEffect(() => {
    let alive = true;
    (async () => {
      let override: string | null = null;
      let loaded = false;
      try {
        const [body, detail] = await Promise.all([
          fetchJson<{ data: EnrichmentData | null }>(`/api/enrichment?editing=true&sourceType=${sourceType}&sourceId=${encodeURIComponent(sourceId)}`),
          sourceType === "content"
            ? fetchJson<{ data: Article }>(`/api/contents/${encodeURIComponent(sourceId)}`)
            : null,
        ]);
        if (!alive) return;
        if (sourceType === "content" && !Number.isSafeInteger(detail?.data.version)) throw new Error("Versão ausente");
        loaded = true;
        if (body.data) {
          version.current = body.data.version;
          setInteresting(body.data.interesting);
          setNotes(body.data.notes ?? "");
          setRefs(body.data.references || []);
          override = body.data.textOverride;
        }
        if (detail) {
          article.current = detail.data;
          setText(detail.data.draft ?? "");
          setProtectedDraft(["aprovado", "publicado"].includes(detail.data.status));
          setLegacyText(override !== detail.data.draft ? override : null);
          return;
        }
      } catch {
        if (alive) {
          setError("Não foi possível carregar o enriquecimento.");
          setLoadFailed(true);
        }
      } finally {
        if (alive) setLoading(false);
      }
      if (!alive || !loaded) return;
      if (override != null) {
        setText(override);
        setTextEdited(true);
        return;
      }
      if (sourceType === "opportunity") {
        if (idea.generatedIdea) {
          setText(idea.generatedIdea);
          return;
        }
        setGeneratingIdea(true);
        try {
          const res = await fetch("/api/opportunities/idea", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: sourceId }),
          });
          const body = (await res.json()) as { data?: { idea: string }; error?: string };
          if (!alive) return;
          if (body.data?.idea) {
            setText(body.data.idea);
            // Guarda no provider: reabrir o card não deve voltar a "gerando".
            onIdeaGenerated?.(sourceId, body.data.idea);
          } else {
            setText(idea.originalText);
            setError(body.error || "Não foi possível gerar a ideia — exibindo o texto padrão.");
          }
        } catch {
          if (!alive) return;
          setText(idea.originalText);
          setError("Não foi possível gerar a ideia — exibindo o texto padrão.");
        } finally {
          if (alive) setGeneratingIdea(false);
        }
        return;
      }
      setText(idea.originalText);
    })();
    return () => {
      alive = false;
    };
  }, [sourceType, sourceId, idea.originalText, idea.generatedIdea, attempt, onIdeaGenerated]);

  // Conversas que originaram a ideia. Busca independente do enriquecimento:
  // falhar aqui não deve impedir o resto do modal. Insights não têm origem
  // rastreada, então só negócios e conteúdos consultam.
  useEffect(() => {
    const base =
      sourceType === "opportunity"
        ? "/api/opportunities"
        : sourceType === "content"
          ? "/api/contents"
          : null;
    if (!base) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`${base}/${encodeURIComponent(sourceId)}/sources`);
        const body = (await res.json()) as { data?: IdeaSource[] };
        if (!res.ok || !Array.isArray(body.data)) throw new Error("Falha nas fontes");
        if (alive) { setSources(body.data); setSourcesFailed(false); }
      } catch {
        if (alive) setSourcesFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sourceType, sourceId, sourcesAttempt]);

  // Fecha o modal garantindo a persistência do que estava pendente.
  const handleClose = async () => {
    if (closing || busy || marking) return;
    setClosing(true);
    try {
      await autosave.flush();
      onClose();
    } catch (err) {
      reportSaveError(err);
    } finally {
      setClosing(false);
    }
  };

  const followSource = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (busy || closing || marking) return;
    const destination = event.currentTarget.pathname;
    setClosing(true);
    try {
      await autosave.flush();
      onClose();
      router.push(destination);
    } catch (err) {
      reportSaveError(err);
    } finally {
      setClosing(false);
    }
  };

  const dialogRef = useModalDialog({
    isOpen: true,
    onClose: () => { void handleClose(); },
    canClose: !closing && !busy && !marking,
  });

  const toggleInteresting = async () => {
    if (marking) return;
    const next = !interesting;
    setMarking(true);
    setInteresting(next);
    try {
      await autosave.flush();
      await put({ interesting: next });
    } catch (err) {
      setInteresting(!next);
      reportSaveError(err);
    } finally {
      setMarking(false);
    }
  };

  const addLink = async () => {
    if (!linkUrl.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/enrichment/reference", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceType,
          sourceId,
          kind: "link",
          title: linkTitle.trim() || null,
          url: linkUrl.trim(),
        }),
      });
      const body = (await res.json()) as { data?: ReferenceItem; error?: string };
      if (body.data) {
        setRefs((r) => [...r, body.data as ReferenceItem]);
        onSaved();
        setLinkTitle("");
        setLinkUrl("");
      } else {
        setError(body.error || "Falha ao adicionar link.");
      }
    } catch {
      setError("Não foi possível adicionar o link.");
    } finally {
      setBusy(false);
    }
  };

  const addImage = async (file: File) => {
    if (!ALLOWED_IMG.includes(file.type)) {
      setError("Tipo de imagem não suportado.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("Imagem maior que 5 MB.");
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append("sourceType", sourceType);
      form.append("sourceId", sourceId);
      form.append("file", file);
      const { data } = await fetchJson<{ data: ReferenceItem }>("/api/enrichment/upload", { method: "POST", body: form });
      setRefs(current => [...current, data]);
      setError(null);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao enviar a imagem.");
    } finally {
      setBusy(false);
    }
  };

  const changeRef = async (id: string, method: "DELETE" | "PATCH") => {
    if (busy || closing) return;
    setBusy(true);
    try {
      await fetchJson(`/api/enrichment/reference?id=${encodeURIComponent(id)}`, { method });
      setRefs(current => method === "DELETE"
        ? current.filter(ref => ref.id !== id)
        : current.map(ref => ref.id === id ? { ...ref, state: "ready" } : ref));
      setError(null);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao atualizar a referência.");
    } finally {
      setBusy(false);
    }
  };

  const createProject = async () => {
    setBusy(true);
    try {
      await autosave.flush();
      // Mesma descrição do cartão. Não enviar notas, links ou texto privado.
      const description = sourceType === "content" ? idea.originalText : idea.pain;
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: idea.title, description, sourceType, sourceId }),
      });
      const body = await res.json();
      const id = body?.data?.id;
      if (id) {
        onClose();
        router.push(`/projetos/${id}`);
      }
      else setError(body?.error || "Falha ao criar projeto.");
    } catch (err) {
      reportSaveError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="ds-modal-backdrop"
      onClick={handleClose}
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        zIndex: 1000,
      }}
    >
      <div
        ref={dialogRef}
        className="ds-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="enrichment-dialog-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          maxHeight: "90vh",
          minWidth: 0, maxWidth: "100%",
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <h2 id="enrichment-dialog-title" style={{ font: "400 20px/28px var(--fontFamily)", overflowWrap: "anywhere", margin: 0 }}>{idea.title}</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Button
              variant={interesting ? "primary" : "outline"}
              size="sm"
              icon="star"
              onClick={toggleInteresting}
              disabled={loading || loadFailed || closing || marking || busy}
              title={interesting ? "Remover de interessantes" : "Marcar como interessante"}
            >
              {interesting ? "Interessante" : "Marcar"}
            </Button>
            <button type="button" className="icon-btn" aria-label="Fechar ideia" onClick={handleClose} disabled={closing || busy || marking} title="Fechar" style={{ background: "none", border: "none", cursor: "pointer", padding: 4 }}>
              <Icon name="x" size={20} />
            </button>
          </div>
        </div>

        {error ? (
          <div role="alert" style={{ padding: "8px 12px", background: "var(--alert-error-bg)", color: "var(--alert-error-fg)", border: "1px solid var(--alert-error-border)", borderRadius: 6, font: "400 13px/18px var(--font-sans)" }}>
            {error}
          </div>
        ) : null}

        {saveFailed ? <Button variant="outline" onClick={async () => {
          setClosing(true);
          await autosave.discard();
          onClose();
        }} disabled={closing || busy || marking}>Descartar alterações não salvas e fechar</Button> : null}
        {loading ? (
          <p style={{ color: "var(--color-muted-foreground)" }}>Carregando…</p>
        ) : loadFailed ? (
          <Button variant="outline" onClick={() => {
            setLoading(true); setLoadFailed(false); setError(null); setAttempt(n => n + 1);
          }}>Tentar carregar novamente</Button>
        ) : (
          <>
            {sourceType === "opportunity" && (idea.pain || idea.context) ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {idea.pain ? (
                  <div style={{ padding: "12px 14px", background: "color-mix(in srgb, var(--background) 45%, var(--backgroundContainer))", borderRadius: 6, flexShrink: 0 }}>
                    <span className="ds-label" style={{ display: "block", marginBottom: 4 }}>Dor identificada</span>
                    <p style={{ margin: 0, font: "400 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>{idea.pain}</p>
                  </div>
                ) : null}
                {idea.context ? (
                  <div style={{ padding: "12px 14px", background: "color-mix(in srgb, var(--background) 45%, var(--backgroundContainer))", borderRadius: 6, flexShrink: 0 }}>
                    <span className="ds-label" style={{ display: "block", marginBottom: 4 }}>O que foi levantado na conversa</span>
                    <p style={{ margin: 0, font: "400 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>{idea.context}</p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {sourceType === "opportunity" && <QualificationPanel id={sourceId} followSource={followSource} />}
            {sourceType === "content" ? <ContentDetails idea={idea} /> : null}

            {sourcesFailed ? <div role="alert">Não foi possível consultar as fontes.
              <Button variant="link" onClick={() => setSourcesAttempt(n => n + 1)}>Tentar novamente</Button>
            </div> : null}
            {sources.length ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span className="ds-label">
                  {sourceConversationCount === 0
                    ? "Fontes de origem"
                    : sourceConversationCount === 1
                    ? "Conversa de origem"
                    : `Conversas de origem (${sourceConversationCount})`}
                </span>
                {sources.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      padding: "12px 14px",
                      background: "color-mix(in srgb, var(--background) 45%, var(--backgroundContainer))",
                      borderRadius: 6,
                      flexShrink: 0,
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                      {s.conversationId ? (
                        <a
                          href={`/conversas/${encodeURIComponent(s.conversationId)}`} onClick={followSource}
                          style={{ color: "var(--textLink)", font: "500 14px/20px var(--font-sans)" }}
                        >
                          {s.conversationTitle || "Conversa sem título"}
                        </a>
                      ) : (
                        <span style={{ font: "500 14px/20px var(--font-sans)", color: "var(--textPrimary)" }}>
                          {s.conversationTitle || "Conversa não encontrada"}
                        </span>
                      )}
                      {s.conversationDate ? (
                        <span style={{ fontSize: 12, color: "var(--color-muted-foreground)" }}>
                          {formatCalendarDate(s.conversationDate, {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                      ) : null}
                    </div>
                    {s.excerpt ? (
                      // Aspas só quando se confirmou que é fala transcrita. O
                      // resto entra sem aspas e rotulado como não confirmado —
                      // inclui os trechos gravados antes da marca de procedência,
                      // que podem ser fala mas não dá para provar. O usuário leva
                      // isso a uma reunião comercial: citar o que ninguém disse
                      // queima a credibilidade do negócio inteiro.
                      <blockquote
                        style={{
                          margin: 0,
                          paddingLeft: 10,
                          borderLeft: "2px solid var(--color-border)",
                          font: "400 14px/20px var(--font-sans)",
                          color: s.fromTranscription ? "var(--textPrimary)" : "var(--color-muted-foreground)",
                          fontStyle: s.fromTranscription ? undefined : "italic",
                        }}
                      >
                        {s.fromTranscription ? (
                          <>
                            <span style={{ display: "block", fontSize: 12 }}>
                              Transcrição · {s.speaker || "Falante não confirmado"}
                              {s.inferredSide && s.inferredSide !== "indeterminado" ? ` · ${s.inferredSide} (estimativa da IA)` : ""}
                            </span>
                            “{s.excerpt}”
                          </>
                        ) : (
                          <>
                            <span
                              style={{
                                display: "block",
                                fontStyle: "normal",
                                fontSize: 11,
                                textTransform: "uppercase",
                                letterSpacing: "0.04em",
                                marginBottom: 2,
                              }}
                            >
                              Síntese sem citação confirmada
                            </span>
                            {s.excerpt}
                          </>
                        )}
                      </blockquote>
                    ) : (
                      // Análises antigas guardavam só a conversa, sem a passagem que
                      // sustentava a ideia — e o texto que sobrou é paráfrase, não fala,
                      // então não dá para reancorar na transcrição. Em vez de exibir um
                      // trecho inventado, aponta o usuário para a origem.
                      <span style={{ fontSize: 13, color: "var(--color-muted-foreground)" }}>
                        Gerada antes do registro de trechos —{" "}
                        {s.conversationId ? (
                          <a href={`/conversas/${encodeURIComponent(s.conversationId)}`} onClick={followSource} style={{ color: "var(--textLink)" }}>
                            abrir a conversa
                          </a>
                        ) : (
                          "conversa indisponível"
                        )}
                        .
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ) : null}

            {legacyText != null && legacyText !== text ? <details>
              <summary>Cópia antiga do modal, preservada para comparação</summary>
              <p style={{ whiteSpace: "pre-wrap" }}>{legacyText || "(texto vazio)"}</p>
              <Button variant="outline" size="sm" disabled={closing || busy || protectedDraft || textEdited}
                onClick={() => { setText(legacyText); setTextEdited(true); autosave.schedule({ textOverride: legacyText }); }}>
                Usar cópia antiga como rascunho
              </Button>
            </details> : null}
            {protectedDraft ? <Button variant="outline" onClick={() => setProtectedDraft(false)}>
              Iniciar novo rascunho e manter a versão aprovada
            </Button> : null}
            <label className="ds-label" htmlFor="enrichment-text">
              {sourceType === "content" ? "Texto do artigo" : "Texto gerado"}{" "}
              {generatingIdea ? "(gerando…)" : textEdited ? "(editado)" : ""}
            </label>
            <textarea
              id="enrichment-text"
              value={text}
              disabled={protectedDraft || generatingIdea || closing || busy}
              placeholder={generatingIdea ? "Gerando a ideia a partir da dor e do contexto…" : undefined}
              onChange={(e) => {
                setText(e.target.value);
                setTextEdited(true);
                autosave.schedule({ textOverride: e.target.value });
              }}
              rows={8}
              style={{ width: "100%", resize: "vertical", flexShrink: 0, boxSizing: "border-box", padding: 8, borderRadius: 5, border: "1px solid var(--color-border)", font: "400 14px/20px var(--font-sans)", background: "var(--background)", color: "var(--textPrimary)" }}
            />

            <label className="ds-label" htmlFor="enrichment-notes">Observações</label>
            <textarea
              id="enrichment-notes"
              value={notes}
              disabled={closing || busy}
              onChange={(e) => {
                setNotes(e.target.value);
                autosave.schedule({ notes: e.target.value });
              }}
              rows={4}
              placeholder="Suas anotações sobre esta ideia…"
              style={{ width: "100%", resize: "vertical", flexShrink: 0, boxSizing: "border-box", padding: 8, borderRadius: 5, border: "1px solid var(--color-border)", font: "400 14px/20px var(--font-sans)", background: "var(--background)", color: "var(--textPrimary)" }}
            />

            <label className="ds-label">Fontes / Referências</label>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {refs.filter((r) => r.kind === "link").map((r) => (
                <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Icon name="documents" size={16} />
                  <a href={r.url} target="_blank" rel="noreferrer" style={{ flex: 1, color: "var(--textLink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {r.title || r.url}
                  </a>
                  <button type="button" disabled={busy || closing} onClick={() => changeRef(r.id, "DELETE")} title="Remover" style={{ background: "none", border: "none", cursor: "pointer" }}>
                    <Icon name="x" size={14} />
                  </button>
                </div>
              ))}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <input aria-label="Título do link" value={linkTitle} onChange={(e) => setLinkTitle(e.target.value)} placeholder="Título (opcional)" style={{ width: 155, maxWidth: "100%", padding: 6, borderRadius: 5, border: "1px solid var(--color-border)", background: "var(--background)", color: "var(--textPrimary)" }} />
                <input aria-label="Endereço do link" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://…" style={{ flex: 1, minWidth: 140, maxWidth: "100%", padding: 6, borderRadius: 5, border: "1px solid var(--color-border)", background: "var(--background)", color: "var(--textPrimary)" }} />
                <Button size="sm" variant="outline" icon="add-more" onClick={addLink} disabled={busy || closing || !linkUrl.trim()}>Adicionar</Button>
              </div>
            </div>

            <label className="ds-label">Imagens</label>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {refs.filter((r) => r.kind === "image").map((r) => (
                <div key={r.id} style={{ position: "relative" }}>
                  {r.state === "pending" ? <Button variant="outline" disabled={busy || closing}
                    onClick={() => changeRef(r.id, "PATCH")}>Recuperar {r.title || "envio pendente"}</Button>
                  : r.state === "removing" ? <span>Limpeza pendente — tente remover novamente</span>
                  : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={r.url} alt={r.title || "imagem"} style={{ width: 96, height: 96, objectFit: "cover", borderRadius: 6, border: "1px solid var(--color-border)" }} />)}
                  <button type="button" disabled={busy || closing} onClick={() => changeRef(r.id, "DELETE")} title="Remover" style={{ position: r.state === "ready" ? "absolute" : "relative", top: 2, right: 2, background: "var(--backgroundContainer)", border: "1px solid var(--color-border)", borderRadius: 999, cursor: "pointer", padding: 2 }}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              ))}
              <button type="button" aria-label="Adicionar imagem" disabled={busy || closing}
                onClick={() => imageInput.current?.click()}
                style={{ width: 96, height: 96, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent", border: "1px dashed var(--color-border)", borderRadius: 6, cursor: "pointer" }}>
                <Icon name="add-more" size={20} color="var(--color-muted-foreground)" />
              </button>
              <input ref={imageInput} type="file" accept={ALLOWED_IMG.join(",")} hidden disabled={busy || closing}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void addImage(f); e.target.value = ""; }} />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: 8, paddingTop: 8, borderTop: "1px solid var(--color-border)" }}>
              <Button variant="outline" onClick={handleClose} disabled={closing || busy || marking}>{closing ? "Salvando…" : "Fechar"}</Button>
              <Button variant="primary" icon="layout-dashboard" iconSpin={busy} onClick={createProject} disabled={busy || closing || marking || generatingIdea}>Abrir ou criar projeto</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
