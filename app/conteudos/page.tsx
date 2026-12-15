"use client";
import { Suspense, useState, useMemo, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import useSWR from "swr";
import { Button, SearchInput, FilterChip, ContentCard, EmptyState, Pagination, StartProjectButton, useEnrichment } from "@/components/ds";
import { FilterRail } from "@/components/lg/FilterRail";
import type { FilterRailSection, FilterOption } from "@/components/lg/FilterRail";
import { usePersistedFilters } from "@/components/lg/usePersistedFilters";
import { useIsMobile } from "@/hooks/useIsMobile";
import { formatContentFormat, formatContentStatus } from "@/lib/presentation/labels";
import { fetchJson } from "@/lib/http";

const PAGE_SIZE = 20;

interface Content {
  id: string;
  title: string;
  /** Formato do conteúdo. Valores legados (youtube/linkedin/blog) foram
   *  migrados em 2026-08-28, mas o tipo segue aberto para não quebrar a UI. */
  platform: string;
  subtype: string | null;
  theme: string;
  outline: string | null;
  draft: string | null;
  version: number;
  approvedDraft: string | null;
  approvedVersion: number | null;
  relevanceScale: number | null;
  mentionCount: number;
  relevanceScore: number;
  status: "sugerido" | "rascunho" | "em_revisao" | "aprovado" | "descartado" | "producao" | "publicado";
  notes: string | null;
  createdAt: string;
}

interface ApiResponse {
  data: Content[];
  total: number;
  counts: Record<string, number>;
  platforms: string[];
}

const fetcher = fetchJson<ApiResponse>;

const CT_STATUS = ["sugerido", "rascunho", "em_revisao", "aprovado", "publicado", "descartado", "producao"] as const;
// Formatos de conteúdo (taxonomia 2026-08-28). O filtro é por formato; o
// subtipo é texto livre e aparece no card, não no rail.
const CT_PLATFORMS = ["artigo", "post", "carrossel", "roteiro"] as const;

type ConteudoFilters = { status: string; platforms: string[]; railOpen: boolean };

const ConteudosPage = ({ review }: { review: boolean }) => {
  const enrichment = useEnrichment();
  const searchParams = useSearchParams();
  const urlQ = searchParams.get("q") ?? "";
  const isMobile = useIsMobile();
  const [q, setQ] = useState(urlQ);
  useEffect(() => { setQ(urlQ); }, [urlQ]);
  const [f, setF] = usePersistedFilters<ConteudoFilters>(review ? null : "conteudos", { status: review ? "sugerido" : "", platforms: [], railOpen: true });
  const [onlyInteresting, setOnlyInteresting] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [coverage, setCoverage] = useState("");
  const [genError, setGenError] = useState<string | null>(null);
  const [drafting, setDrafting] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, DraftEdit | null>>({});
  const [previews, setPreviews] = useState<Record<string, { draft: string; version: number }>>({});
  const [page, setPage] = useState(1);

  const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
  if (q.trim()) query.set("search", q.trim());
  if (f.status) query.set("status", f.status);
  f.platforms.forEach((platform) => query.append("platform", platform));
  if (onlyInteresting) query.set("interesting", "true");
  const { data, error, isLoading, mutate, isValidating } = useSWR<ApiResponse>(
    `/api/contents?${query}`,
    fetcher,
    { revalidateOnFocus: false }
  );

  const items = useMemo(() => data?.data ?? [], [data]);

  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  useEffect(() => { if (onlyInteresting) void mutate(); }, [enrichment?.isInteresting, onlyInteresting, mutate]);

  useEffect(() => {
    setPage(1);
  }, [q, f.status, f.platforms, onlyInteresting]);
  useEffect(() => {
    if (data && page > pageCount) setPage(pageCount);
  }, [page, pageCount, data]);

  const setSt = async ({ id, version }: Content, s: string) => {
    setGenError(null);
    try {
      await fetchJson(`/api/contents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: s, expectedVersion: version }),
      });
      await mutate();
    } catch (err) {
      console.error("Failed to update content status:", err);
      setGenError(err instanceof Error ? err.message : "Não foi possível atualizar o status.");
    }
  };

  const generateDraft = async ({ id, version }: Content) => {
    if (drafting) return;
    setGenError(null);
    setDrafting(id);
    try {
      const res = await fetch(`/api/contents/${id}/draft`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedVersion: version }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setGenError(body?.error || `Falha ao gerar rascunho (HTTP ${res.status}).`);
        return;
      }
      const { data } = await res.json();
      if (data.preview) {
        setPreviews(current => ({ ...current, [id]: { draft: data.draft, version: data.version } }));
      } else await mutate();
    } catch {
      setGenError("Não foi possível gerar o rascunho. Verifique a conexão e tente novamente.");
    } finally {
      setDrafting(null);
    }
  };

  const generate = async () => {
    setGenerating(true);
    setCoverage("");
    setGenError(null);
    try {
      const res = await fetch("/api/contents/analyze", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setGenError(body?.error || `Falha ao gerar conteúdos (HTTP ${res.status}).`);
        return;
      }
      const { summary } = await res.json();
      setCoverage(`${summary.suggestions} sugestão(ões) com origem em um recorte de ${summary.conversationsAnalyzed} de ${summary.eligible} conversas elegíveis. ${summary.rejected} descartada(s) por falta de fonte válida.`);
      await mutate();
    } catch {
      setGenError("Não foi possível gerar conteúdos. Verifique a conexão e tente novamente.");
    } finally {
      setGenerating(false);
    }
  };

  /* ── Rail de filtros (desktop: aside 220px; mobile: chips roláveis) ── */

  const statusOptions = useMemo<FilterOption[]>(() => {
    const counts = data?.counts ?? {};
    return [
      { value: "", label: "Todos", count: Object.values(counts).reduce((sum, count) => sum + count, 0) },
      ...CT_STATUS
        .filter((s) => s !== "producao" || counts.producao || f.status === "producao")
        .map((s) => ({ value: s, label: formatContentStatus(s), count: counts[s] ?? 0 })),
    ];
  }, [data?.counts, f.status]);

  const platformOptions = useMemo<FilterOption[]>(() => {
    const present = new Set<string>(data?.platforms ?? []);
    for (const p of f.platforms) present.add(p);
    return [
      ...CT_PLATFORMS,
      ...[...present].filter((p) => !CT_PLATFORMS.includes(p as (typeof CT_PLATFORMS)[number])),
    ].map((p) => ({ value: p, label: formatContentFormat(p) }));
  }, [data?.platforms, f.platforms]);

  const sections = useMemo<FilterRailSection[]>(() => {
    const s: FilterRailSection[] = [
      { kind: "status", title: "Status", options: statusOptions, value: f.status, onChange: (v) => setF({ status: v }) },
    ];
    if (platformOptions.length) {
      s.push({ kind: "checks", title: "Plataforma", options: platformOptions, values: f.platforms, onChange: (vs) => setF({ platforms: vs }) });
    }
    s.push({
      kind: "checks",
      title: "Filtros",
      options: [{ value: "interesting", label: "Só interessantes" }],
      values: onlyInteresting ? ["interesting"] : [],
      onChange: (values) => setOnlyInteresting(values.includes("interesting")),
    });
    return s;
  }, [statusOptions, platformOptions, f.status, f.platforms, onlyInteresting, setF]);

  const railFilterCount = (f.status ? 1 : 0) + f.platforms.length + (onlyInteresting ? 1 : 0);

  const rail = (
    <FilterRail
      open
      sections={sections}
      style={{ width: 200 }}
      onClear={railFilterCount ? () => { setF({ status: "", platforms: [] }); setOnlyInteresting(false); } : undefined}
    />
  );

  /* ── Cabeçalho editorial e ferramentas da coleção ── */

  const header = (
    <header className="pgm-content-hero">
      <div>
        <p className="pgm-page-eyebrow">Estúdio editorial · {total} {total === 1 ? 'sugestão' : 'sugestões'}</p>
        <h1>Conteúdos</h1>
      </div>
      <div className="pgm-content-hero__actions">
        {isMobile ? null : (
          <Button variant="outline" icon="refresh-cw" iconSpin={isValidating} title="Atualizar lista" onClick={() => mutate()} />
        )}
        <Button variant="primary" icon="sparkles" iconSpin={generating} onClick={generate} disabled={generating}>
          {generating ? "Gerando..." : "Gerar com até 20 conversas recentes"}
        </Button>
        {isMobile ? (
          <Button variant="outline" onClick={() => setMobileActionsOpen((open) => !open)}>
            Mais ações ▾
          </Button>
        ) : null}
      </div>
      {isMobile && mobileActionsOpen ? (
        <div className="pgm-content-mobile-actions">
          <Button variant="outline" icon="refresh-cw" iconSpin={isValidating} onClick={() => mutate()}>
            Atualizar lista
          </Button>
        </div>
      ) : null}
    </header>
  );

  const collectionToolbar = (
    <div className="pgm-content-toolbar">
      <SearchInput value={q} onChange={setQ} placeholder="Buscar conteúdos" />
      {isMobile ? (
        <FilterChip active={mobileFiltersOpen} onClick={() => setMobileFiltersOpen((open) => !open)} count={railFilterCount || null}>
          Filtros
        </FilterChip>
      ) : null}
      <span className="pgm-content-toolbar__count">
        <strong>{total}</strong>
        <span>sugest{total !== 1 ? "ões" : "ão"}</span>
      </span>
    </div>
  );

  /* ── Conteúdo: alertas, grid de cards, paginação, vazios ── */

  const content = (
    <>
      {coverage && <p role="status">{coverage}</p>}
      {genError ? (
        <div
          role="alert"
          style={{
            marginBottom: 16,
            padding: "10px 14px",
            background: "var(--alert-error-bg)",
            color: "var(--alert-error-fg)",
            border: "1px solid var(--alert-error-border)",
            borderRadius: "var(--radius-lg)",
            font: "400 13px/18px var(--fontFamily)",
          }}
        >
          {genError}
        </div>
      ) : null}

      {error ? (
        <div role="alert" style={{ padding: 16, marginBottom: 16, background: "var(--alert-error-bg)", color: "var(--alert-error-fg)", border: "1px solid var(--alert-error-border)", borderRadius: "var(--radius-lg)" }}>
          Erro ao carregar conteúdos. Por favor, tente novamente.
        </div>
      ) : null}

      {error ? null : isLoading ? (
        <div className="pgm-content-grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="ds-card pgm-content-card" style={{ height: 220 }} />
          ))}
        </div>
      ) : items.length ? (
        <>
          <div className="pgm-content-grid">
            {items.map((c) => (
              <div key={c.id} style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                <ContentCard
                  style={{ height: "auto", flex: 1 }}
                  title={c.title}
                  platform={c.platform}
                  subtype={c.subtype}
                  theme={c.theme}
                  outline={c.outline || undefined}
                  mentionCount={c.mentionCount}
                  relevanceScore={c.relevanceScore}
                  relevanceScale={c.relevanceScale}
                  status={c.status}
                  createdAt={c.createdAt}
                  sourceId={c.id}
                  enrichText={c.theme}
                  draft={c.draft}
                  editing={Boolean(edits[c.id])}
                  onApprove={() => {
                    if (c.status === "sugerido") return generateDraft(c);
                    if (c.status === "rascunho") return setSt(c, "em_revisao");
                    if (c.status === "em_revisao") return setSt(c, "aprovado");
                    if (c.status === "aprovado") return setSt(c, "publicado");
                  }}
                  onDiscard={() => setSt(c, "descartado")}
                  action={
                    <StartProjectButton
                      sourceType="content"
                      sourceId={c.id}
                      title={c.title}
                      description={c.theme}
                      style={{ alignSelf: "flex-start" }}
                    />
                  }
                  footer={c.draft !== null || previews[c.id] || c.status !== "sugerido" ? (
                    <details>
                      <summary style={{ font: "500 12px/16px var(--fontFamily)", cursor: "pointer" }}>Editar / regerar rascunho</summary>
                      <DraftEditor content={c} edit={edits[c.id] ?? null}
                        setEdit={value => setEdits(current => ({ ...current, [c.id]: value }))} preview={previews[c.id]} onSaved={mutate}
                        onRegenerate={() => generateDraft(c)} regenerating={drafting === c.id} />
                    </details>
                  ) : undefined}
                />
              </div>
            ))}
          </div>
          <Pagination page={page} pageCount={pageCount} onChange={setPage} />
        </>
      ) : q || f.status || f.platforms.length || onlyInteresting ? (
        <EmptyState icon="file-text" title="Nenhum conteúdo encontrado" message="Nenhum conteúdo corresponde aos filtros selecionados." />
      ) : (
        <EmptyState
          icon="file-text"
          title="Nenhuma sugestão de conteúdo"
          message="Use Gerar Conteúdos para criar sugestões a partir das conversas processadas."
        />
      )}
    </>
  );

  /* ── Layout: desktop = rail à esquerda da coluna; mobile = chips no topo ── */

  if (isMobile) {
    return (
      <div className="pgm-content-page">
        {header}
        {collectionToolbar}
        {mobileFiltersOpen ? <div className="pgm-content-mobile-filters">{rail}</div> : null}
        {content}
      </div>
    );
  }

  return (
    <div className="pgm-content-page">
      {header}
      <div className="pgm-content-layout">
        <div className="pgm-content-rail">
          {rail}
          <div className="pgm-content-flow" aria-label="Fluxo editorial">
            <p>Fluxo</p>
            <span>Sugestão → rascunho → revisão → publicação</span>
          </div>
        </div>
        <div className="pgm-content-results">
          {collectionToolbar}
          {content}
        </div>
      </div>
    </div>
  );
};

export default function ConteudosRoute() {
  return <Suspense fallback={null}><ContentsQuery /></Suspense>;
}

function ContentsQuery() {
  const review = useSearchParams().get("fila") === "revisar";
  return <ConteudosPage key={String(review)} review={review} />;
}

type DraftEdit = { text: string; version: number };
function DraftEditor({ content, preview, onSaved, onRegenerate, regenerating, edit, setEdit }: {
  edit: DraftEdit | null;
  setEdit: (value: DraftEdit | null) => void;
  content: Content;
  preview?: { draft: string; version: number };
  onSaved: () => Promise<unknown>;
  onRegenerate: () => void;
  regenerating: boolean;
}) {
  const { id, draft, version, approvedDraft, approvedVersion, status } = content;
  // Fixe a versão quando a edição começar. Uma atualização do SWR não pode
  // trocar nem o texto local nem a revisão usada para protegê-lo.
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const protectedDraft = status === "publicado" || status === "aprovado";
  const stale = edit && edit.version !== version;
  const save = async () => {
    if (!edit || stale) return;
    setSaving(true);
    setSaveError(null);
    try {
      await fetchJson(`/api/contents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draft: edit.text, expectedVersion: edit.version, newDraft: protectedDraft }),
      });
      await onSaved();
      setEdit(null);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Não foi possível salvar o rascunho.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div style={{ marginTop: 8 }}>
      {saveError || stale ? <p role="alert">{stale ? "O conteúdo mudou. Copie seu texto antes de recarregar." : saveError}</p> : null}
      {protectedDraft ? <p>Salvar abre um novo rascunho e mantém a última versão aprovada.</p> : null}
      {approvedDraft != null && draft !== approvedDraft ? (
        <details><summary>Versão aprovada {approvedVersion}</summary><p style={{ whiteSpace: "pre-wrap" }}>{approvedDraft}</p></details>
      ) : null}
      <textarea
        aria-label="Editar rascunho do conteúdo"
        value={edit?.text ?? draft ?? ""}
        disabled={saving}
        onChange={(e) => setEdit({ text: e.target.value, version: edit?.version ?? version })}
        rows={14}
        style={{ width: "100%", boxSizing: "border-box", font: "400 13px/19px var(--fontFamily)", background: "transparent", color: "inherit", border: "1px solid var(--color-border)", borderRadius: 5, padding: 8, resize: "vertical" }}
      />
      <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
        <Button variant="primary" size="sm" onClick={save} disabled={saving || !!stale || !edit || edit.text === draft}>
          {saving ? "Salvando..." : protectedDraft ? "Salvar como novo rascunho" : "Salvar rascunho"}
        </Button>
        <Button variant="outline" size="sm" onClick={onRegenerate} disabled={regenerating || saving || !!edit || status === "descartado"}>
          {regenerating ? "Gerando..." : "Gerar alternativa"}
        </Button>
        {edit ? <Button variant="outline" size="sm" disabled={saving} onClick={() => {
          setEdit(null); setSaveError(null); void onSaved();
        }}>Descartar edição local</Button> : null}
      </div>
      {preview?.version === version ? <div>
        <h4>Alternativa da IA ainda não salva</h4>
        <p style={{ whiteSpace: "pre-wrap" }}>{preview.draft}</p>
        <Button size="sm" disabled={saving || !!edit} onClick={() => setEdit({ text: preview.draft, version })}>Usar no editor</Button>
      </div> : null}
    </div>
  );
}
