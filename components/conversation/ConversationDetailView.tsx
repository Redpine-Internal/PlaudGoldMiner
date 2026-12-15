"use client";
import { qualificationLabel, type QualificationSummary } from "@/lib/qualification/presentation";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { unsupportedAudioFormat } from "@/lib/presentation/audio-format";
import { Icon, Tabs, TypeBadge, StatusBadge, EmptyState, Button, ScoreBadge, Markdown } from "@/components/ds";
import type { ConversationAiAnalysis } from "@/lib/ai/conversation-analysis-store";
import { formatOpportunityStatus, formatOpportunityType } from "@/lib/presentation/labels";
import { formatCalendarDate } from "@/lib/presentation/calendar-date";
import { ApiError, fetchJson } from "@/lib/http";
import type { ConversationType } from "@/lib/conversations/classification";
import { isMiningEligibleConversationType } from "@/lib/conversations/classification";
import { ConversationTypeSelect } from "@/components/conversation/ConversationTypeSelect";

interface ConversationDetail {
  id: string;
  title: string;
  date: string;
  duration: string | null;
  type: ConversationType;
  status: "processado" | "pendente" | "aguardando_transcricao" | "processando" | "erro";
  summary: string | null;
  transcription: string | null;
  topics: string | null;
  participants: string | null;
  tags: string | null;
  audioUrl?: string | null;
  source: string;
  localConversationId?: string | null;
  aiAnalysis?: ConversationAiAnalysis | null;
  suggestedType?: ConversationType | null;
}

interface Opportunity {
  id: string;
  title: string;
  pain: string;
  type: string;
  score: number;
  qualification?: QualificationSummary | null;
  status: string;
}

export async function fetchConversationResource<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    return await fetchJson<T>(url, { signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("O carregamento demorou mais que o esperado. Tente novamente.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

type Tab = "resumo" | "analise" | "transcricao" | "insights";

const h4: React.CSSProperties = { font: "500 15px/22px var(--font-sans)", margin: "0 0 10px", display: "flex", alignItems: "center", gap: 8 };
const chip: React.CSSProperties = {
  padding: "4px 8px",
  font: "400 12px/16px var(--font-sans)",
  borderRadius: 5,
  background: "var(--color-muted)",
  color: "var(--color-muted-foreground)",
};

function parseList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function ConversationDetailView({ id, remotePlaud = false }: { id: string; remotePlaud?: boolean }) {
  const url = `/api/conversations/${encodeURIComponent(id)}${remotePlaud ? "?source=plaud" : ""}`;
  return <ConversationDetailContent key={url} id={id} url={url} />;
}

function ConversationDetailContent({ id, url }: { id: string; url: string }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("resumo");
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);


  const { data: conversationData, error: conversationError, isLoading, isValidating, mutate: mutateConversation } = useSWR<{ data: ConversationDetail }>(
    url,
    fetchConversationResource,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const c = conversationData?.data;
  const plaud = c?.source === "plaud";
  const localId = c?.localConversationId ?? (plaud ? null : c?.id);
  const eligible = isMiningEligibleConversationType(c?.type);
  const { data: opportunitiesData, error: opportunitiesError, isLoading: loadingOpportunities, isValidating: validatingOpportunities, mutate: mutateOpportunities } = useSWR<{ data: Opportunity[] }>(
    eligible && localId ? `/api/conversations/${localId}/opportunities` : null,
    fetchConversationResource,
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const analyze = async () => {
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const res = await fetch(localId ? "/api/process" : "/api/plaud/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(localId ? { conversationId: localId } : { fileId: c?.id ?? id }),
      });
      const json = await res.json();
      if (!localId && res.status === 409 && json?.data?.conversationId) {
        router.replace(`/conversas/${json.data.conversationId}`);
        return;
      }
      if (!res.ok) {
        throw new Error(json?.error || "Falha ao analisar a conversa.");
      }
      await Promise.all([mutateConversation(), mutateOpportunities()]);
      setTab(json.data.aiAnalysis ? "analise" : "insights");
    } catch (e) {
      setAnalyzeError(e instanceof Error ? e.message : "Falha ao analisar a conversa.");
    } finally {
      setAnalyzing(false);
    }
  };

  const backLink = (
    <Button variant="outline" icon="arrow-left" iconSize={16} onClick={() => router.push("/conversas")}>
      Voltar
    </Button>
  );

  if (conversationError) {
    const notFound = conversationError instanceof ApiError && conversationError.status === 404;
    return (
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        <div style={{ marginBottom: 16 }}>{backLink}</div>
        {notFound ? (
          <EmptyState icon="x" title="Conversa não encontrada" message="Esta conversa não está mais disponível. Volte à lista para escolher outra." />
        ) : (
          <div role="alert" style={{ display: "grid", gap: 12 }}>
            <p>{conversationError instanceof Error ? conversationError.message : "Não foi possível carregar esta conversa."}</p>
            <div><Button variant="outline" onClick={() => void mutateConversation()} disabled={isValidating}>{isValidating ? "Tentando…" : "Tentar novamente"}</Button></div>
          </div>
        )}
      </div>
    );
  }

  if (isLoading) {
    return (
      <div role="status" style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 80, gap: 12 }}>
        {backLink}
        <Icon name="reload" size={32} className="ds-spin" color="var(--color-muted-foreground)" />
        <p style={{ font: "400 14px/20px var(--font-sans)", color: "var(--color-muted-foreground)" }}>Carregando conversa...</p>
      </div>
    );
  }

  const opps = eligible ? opportunitiesData?.data ?? [] : [];

  if (!c) {
    return (
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        <div style={{ marginBottom: 16 }}>{backLink}</div>
        <EmptyState icon="x" title="Conversa não encontrada" message="Não foi possível carregar os detalhes desta conversa." />
      </div>
    );
  }

  const participants = parseList(c.participants);
  const topics = parseList(c.topics);
  const tags = parseList(c.tags);
  const status = c.status === "processando" ? "pendente" : c.status;
  const activeTab = tab === "analise" && !c.aiAnalysis ? "resumo" : tab;
  const tabsId = `conversation-detail-${id}`;

  return (
    <div style={{ maxWidth: 960, margin: "0 auto", paddingBottom: 40 }}>
      <div style={{ marginBottom: 16 }}>{backLink}</div>

      {/* Header */}
      <div style={{ paddingBottom: 20, marginBottom: 20 }}>
        <h1 style={{ font: "400 28px/34px var(--fontFamily)", margin: "0 0 12px" }}>{c.title}</h1>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <TypeBadge type={c.type} />
          <StatusBadge status={status} />
          {localId ? (
            <ConversationTypeSelect
              conversationId={localId}
              value={c.type}
              onSaved={(type) => {
                setTab("resumo");
                setAnalyzeError(null);
                void mutateOpportunities({ data: [] }, { revalidate: isMiningEligibleConversationType(type) });
                void mutateConversation(
                  current => current ? { data: { ...current.data, type, aiAnalysis: null, suggestedType: null } } : current,
                  { revalidate: true }
                );
              }}
            />
          ) : null}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, font: "400 13px/18px var(--font-sans)", color: "var(--color-muted-foreground)" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Icon name="calendar" size={14} />
            {formatCalendarDate(c.date)}
          </span>
          {c.duration ? (
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Icon name="clock" size={14} />
              {c.duration}
            </span>
          ) : null}
        </div>
        {c.audioUrl ? (
          <ConversationAudio key={c.audioUrl} url={c.audioUrl} title={c.title} onRefresh={() => mutateConversation()} refreshing={isValidating} />
        ) : null}
        {c.suggestedType === "treinamento" ? (
          <p>Esta gravação parece uma apresentação. Confira se o tipo adequado é Treinamento.</p>
        ) : null}
        {c.transcription?.trim() && ((!localId && plaud) ||
          (eligible && (plaud ? !c.aiAnalysis : c.status !== "processado"))) ? (
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 8 }}>
            <Button icon={analyzing ? "reload" : "sparkles"} iconSpin={analyzing} disabled={analyzing} onClick={analyze} style={{ alignSelf: "flex-start" }}>
              {analyzing ? "Aguarde…" : localId ? "Analisar conversa" : "Adicionar ao acervo"}
            </Button>
            {analyzeError ? (
              <span role="alert" style={{ font: "400 13px/18px var(--font-sans)", color: "var(--accent-error)" }}>{analyzeError}</span>
            ) : (
              <span style={{ font: "400 12px/16px var(--font-sans)", color: "var(--color-muted-foreground)" }}>
                {!localId ? "Adicione a gravação para classificá-la antes de analisar."
                  : plaud ? "Gera uma análise própria e novos negócios sem substituir o resumo original do Plaud."
                    : "Gera uma análise e identifica novos negócios nesta conversa."}
              </span>
            )}
          </div>
        ) : c.transcription?.trim() && !eligible ? (
          <p style={{ marginTop: 16, color: "var(--color-muted-foreground)" }}>
            Classifique esta gravação como uma reunião elegível para liberar a análise. Treinamentos permanecem somente no acervo.
          </p>
        ) : null}
      </div>

      <Tabs
        idBase={tabsId}
        aria-label="Conteúdo da conversa"
        tabs={[
          { id: "resumo", label: plaud ? "Resumo do Plaud" : "Resumo" },
          ...(c.aiAnalysis ? [{ id: "analise", label: "Análise da IA" }] : []),
          { id: "transcricao", label: "Transcrição" },
          { id: "insights", label: "Negócios" },
        ]}
        style={{ overflowX: "auto" }}
        active={activeTab}
        onChange={(id) => setTab(id as Tab)}
      />

      <div
        id={`${tabsId}-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-tab-${activeTab}`}
        tabIndex={0}
        style={{ paddingTop: 24 }}
      >
        {activeTab === "resumo" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
            <div>
              <h4 style={h4}>Resumo</h4>
              {c.summary ? (
                <Markdown>{c.summary}</Markdown>
              ) : (
                <p style={{ margin: 0, font: "400 14px/22px var(--font-sans)", color: "var(--color-muted-foreground)", fontStyle: "italic" }}>
                  {plaud ? "O resumo desta gravação ainda não está disponível no Plaud." : "O resumo desta conversa ainda não está disponível."}
                </p>
              )}
            </div>
            {participants.length ? (
              <div>
                <h4 style={h4}>
                  <Icon name="user" size={16} />
                  Participantes
                </h4>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {participants.map((p) => (
                    <span key={p} style={chip}>
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            {topics.length ? (
              <div>
                <h4 style={h4}>
                  <Icon name="tag" size={16} />
                  Tópicos
                </h4>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {topics.slice(0, 15).map((t) => (
                    <span key={t} style={{ ...chip, background: "var(--brand)", color: "var(--app-on-ink)" }}>
                      {t}
                    </span>
                  ))}
                  {topics.length > 15 ? <span style={chip}>+{topics.length - 15}</span> : null}
                </div>
              </div>
            ) : null}
            {tags.length ? (
              <div>
                <h4 style={h4}>Tags</h4>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {tags.map((t) => (
                    <span key={t} style={{ ...chip, background: "var(--type-reuniao-bg)", color: "var(--type-reuniao-fg)" }}>
                      #{t}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            {opps.length ? (
              <div>
                <h4 style={h4}>
                  <Icon name="lightbulb" size={16} />
                  Novos Negócios ({opps.length})
                </h4>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {opps.slice(0, 3).map((o) => (
                    <div
                      key={o.id}
                      style={{ padding: 14, background: "color-mix(in srgb, var(--color-muted) 50%, transparent)", borderRadius: "var(--radius-lg)" }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                        <span style={{ font: "500 14px/20px var(--font-sans)" }}>{o.title}</span>
                        {o.qualification === undefined ? <ScoreBadge score={o.score} /> :
                          <small>{qualificationLabel(o.qualification)}{o.qualification && o.qualification.meetingId !== localId ? " (outra conversa)" : ""}</small>}
                      </div>
                      <p style={{ margin: "4px 0 0", font: "400 13px/18px var(--font-sans)", color: "var(--color-muted-foreground)" }}>{o.pain}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : activeTab === "analise" && c.aiAnalysis ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
            <div>
              <h4 style={h4}>
                <Icon name="sparkles" size={16} />
                Análise da IA
              </h4>
              <Markdown>{c.aiAnalysis.summary}</Markdown>
            </div>
            {c.aiAnalysis.problems.length ? (
              <div>
                <h4 style={h4}>Problemas e dores identificados</h4>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {c.aiAnalysis.problems.map((problem, index) => (
                    <div
                      key={`${problem.description}-${index}`}
                      style={{ padding: 14, background: "color-mix(in srgb, var(--color-muted) 50%, transparent)", borderRadius: "var(--radius-lg)" }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
                        <span style={{ font: "500 14px/20px var(--font-sans)" }}>{problem.description}</span>
                        <span style={chip}>Severidade {problem.severity}</span>
                      </div>
                      <p style={{ margin: "4px 0 0", font: "400 13px/18px var(--font-sans)", color: "var(--color-muted-foreground)" }}>
                        {problem.mentions} {problem.mentions === 1 ? "menção" : "menções"}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            {c.aiAnalysis.topics.length ? (
              <div>
                <h4 style={h4}>Tópicos identificados pela IA</h4>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {c.aiAnalysis.topics.map((topic) => <span key={topic} style={chip}>{topic}</span>)}
                </div>
              </div>
            ) : null}
          </div>
        ) : activeTab === "transcricao" ? (
          c.transcription ? (
            <p style={{ margin: 0, font: "400 16px/26px var(--font-text)", color: "var(--color-foreground)", whiteSpace: "pre-wrap" }}>
              {c.transcription}
            </p>
          ) : (
            <EmptyState icon="file-text" title="Transcrição não disponível" message="A transcrição desta conversa ainda não foi processada." />
          )
        ) : opportunitiesError ? (
          <div role="alert" style={{ display: "grid", gap: 12 }}>
            <p>{opportunitiesError instanceof Error ? opportunitiesError.message : "Não foi possível carregar os negócios desta conversa."}</p>
            <div><Button variant="outline" onClick={() => void mutateOpportunities()} disabled={validatingOpportunities}>{validatingOpportunities ? "Tentando…" : "Tentar novamente"}</Button></div>
          </div>
        ) : loadingOpportunities ? (
          <p role="status">Carregando negócios da conversa…</p>
        ) : opps.length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h4 style={{ ...h4, marginBottom: 0 }}>Novos Negócios Detectados ({opps.length})</h4>
            {opps.map((o) => (
              <div
                key={o.id}
                style={{ padding: 16, background: "color-mix(in srgb, var(--color-muted) 50%, transparent)", borderRadius: "var(--radius-lg)" }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                  <span style={{ font: "500 16px/24px var(--font-sans)" }}>{o.title}</span>
                  {o.qualification === undefined ? <ScoreBadge score={o.score} /> :
                          <small>{qualificationLabel(o.qualification)}{o.qualification && o.qualification.meetingId !== localId ? " (outra conversa)" : ""}</small>}
                </div>
                <p style={{ margin: "0 0 8px", font: "400 14px/20px var(--font-sans)", color: "var(--color-muted-foreground)" }}>{o.pain}</p>
                <div style={{ display: "flex", gap: 8 }}>
                  <span style={{ ...chip, background: "var(--brand)", color: "var(--app-on-ink)" }}>{formatOpportunityType(o.type)}</span>
                  <span style={chip}>{formatOpportunityStatus(o.status)}</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState icon="lightbulb" title="Nenhum negócio detectado" message="Não foram detectados novos negócios nesta conversa." />
        )}
      </div>
    </div>
  );
}

function ConversationAudio({ url, title, onRefresh, refreshing }: {
  url: string;
  title: string;
  onRefresh: () => Promise<unknown>;
  refreshing: boolean;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [unsupported, setUnsupported] = useState<string | null>(null);
  useEffect(() => {
    setUnsupported(unsupportedAudioFormat(url));
  }, [url]);
  const retry = async () => {
    try {
      await onRefresh();
      setFailed(false);
      audio.current?.load();
    } catch {
      setFailed(true);
    }
  };
  return (
    <div style={{ marginTop: 16 }}>
      <audio ref={audio} src={url} controls preload="metadata" aria-label={`Áudio de ${title}`} onError={() => setFailed(true)} onLoadedMetadata={() => setFailed(false)} style={{ width: "100%", maxWidth: 560, height: 48 }}>
        Seu navegador não suporta reprodução de áudio.
      </audio>
      {unsupported ? (
        <div role="status" style={{ marginTop: 8 }}>
          <p style={{ margin: "0 0 8px" }}>
            Esta gravação está em {unsupported}, formato que o Safari não reproduz.
            Baixe o arquivo para ouvir, ou abra esta conversa no Chrome ou no Firefox.
          </p>
          <a href={url} download className="ds-button ds-button--outline ds-button--sm">
            Baixar o áudio
          </a>
        </div>
      ) : failed ? (
        <div role="alert"><p>Não foi possível carregar o áudio. O link pode ter expirado.</p><Button variant="outline" size="sm" onClick={() => void retry()} disabled={refreshing}>{refreshing ? "Atualizando áudio…" : "Tentar carregar o áudio novamente"}</Button></div>
      ) : null}
    </div>
  );
}
