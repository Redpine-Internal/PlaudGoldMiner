"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ds/Button";
import styles from "@/components/ds/commercial-screening.module.css";
import { ApiError, fetchJson } from "@/lib/http";
import { formatCalendarDate } from "@/lib/presentation/calendar-date";
import type { ContextResult } from "@/lib/qualification/contextual";
import type { CommercialRole } from "@/lib/qualification/commercial-role";
import type { RoleReview } from "@/lib/qualification/role-review";

interface Conversation {
  meetingId: string;
  title: string | null;
  date: string | null;
  linked: boolean;
}

type ContextSource = Conversation & { revision: string };

interface ScreeningPage {
  data: Array<Conversation & { cue: "pedido" | "mencao"; excerpt: string; role?: CommercialRole }>;
  contextSources?: ContextSource[];
  scanned: number;
  nextCursor: string | null;
}

const verdicts = {
  pedido: "Pedido do comprador identificado",
  negociacao: "Negociação sem pedido confirmado",
  inconclusivo: "Evidência insuficiente para concluir",
  sem_sinal: "Nenhum sinal comercial no recorte analisado",
} satisfies Record<ContextResult["verdict"], string>;

const authors = {
  cliente: "Fala atribuída ao cliente",
  consultoria: "Fala atribuída à consultoria",
  indeterminado: "Autoria incerta",
};
const basis = {
  rotulo: "identificação explícita",
  registro: "classificação desta transcrição",
  falas: "indícios em outras falas",
  classificador: "análise da IA por participante",
  conflito: "indícios contraditórios",
  ausente: "evidência insuficiente",
};
const warnings = {
  relato: "Pode ser um relato de outra pessoa.",
  compra: "A consultoria pode estar comprando ou solicitando informações.",
  insumo: "O pedido pode ser de informações para preparar uma oferta.",
  execucao: "A frase pode tratar de um serviço em execução.",
  encerrada: "Há sinal de fechamento depois da frase.",
  oferta: "A fala parece uma oferta do prestador.",
} satisfies Record<NonNullable<CommercialRole["warning"]>, string>;

function Attribution({ role }: { role?: CommercialRole }) {
  return (
    <div className={styles.attribution}>
      {role ? <>{authors[role.author]} · {basis[role.basis]}</> : authors.indeterminado}
      {role?.warning && <div>{warnings[role.warning]}</div>}
    </div>
  );
}

function AuthorResult({ review }: { review: RoleReview }) {
  if (review.partialAuthor) {
    return (
      <div className={styles.partial}>
        <strong>Autoria parcial · {review.partialAuthor === "cliente" ? "provável cliente" : "provável consultoria"}</strong>
        <div>Há indícios sobre quem falou. O papel da outra parte segue incerto.</div>
        {review.role.warning && <div>{warnings[review.role.warning]}</div>}
        <div>Essa leitura sozinha não confirma um pedido de compra.</div>
      </div>
    );
  }
  return (
    <>
      <Attribution role={review.role} />
      <div>
        {review.missing === "autor" ? "A IA não conseguiu determinar o papel de quem disse essa frase."
          : review.missing === "outro_lado" ? "Faltou confirmar quem representa o outro lado da negociação."
          : review.role.basis === "classificador" ? "A IA identificou os dois lados na conversa."
          : review.consulted ? "As evidências de autoria são contraditórias."
          : "A verificação usou apenas os dados locais."}
      </div>
    </>
  );
}

function signalLabel(item: ScreeningPage["data"][number]) {
  if (item.cue === "mencao") return "Menção a conferir";
  if (item.role?.warning || item.role?.author === "consultoria" || item.role?.basis === "conflito") {
    return "Solicitação a conferir";
  }
  return "Possível pedido";
}

type Mode = "contexto" | "papeis";
type ReviewState = "idle" | "loading" | "error" | "stale" | ContextResult | RoleReview;

function validReview(data: ContextResult | RoleReview, mode: Mode) {
  if (!data || typeof data !== "object") return false;
  if ("role" in data) {
    const r = data.role;
    const partial = data.partialAuthor;
    if (partial !== undefined && (!data.consulted || data.missing !== "outro_lado" ||
      r?.author !== "indeterminado" || r.basis !== "ausente" ||
      (partial !== "cliente" && partial !== "consultoria") ||
      (r.warning !== undefined && (partial !== "consultoria" || !["oferta", "compra"].includes(r.warning))))) return false;
    return mode === "papeis" && typeof data.consulted === "boolean" && !!r &&
      (data.missing === undefined || (data.consulted && r.author === "indeterminado" &&
        (data.missing === "autor" || data.missing === "outro_lado"))) &&
      Object.hasOwn(authors, r.author) && Object.hasOwn(basis, r.basis) &&
      (r.warning === undefined || Object.hasOwn(warnings, r.warning));
  }
  if (mode !== "contexto" || !Object.hasOwn(verdicts, data.verdict) || typeof data.sampled !== "boolean") return false;
  const needsExcerpt = data.verdict === "pedido" || data.verdict === "negociacao" ||
    (data.verdict === "inconclusivo" && data.reason === "vigencia");
  return needsExcerpt === ("excerpt" in data) &&
    (!("excerpt" in data) || (typeof data.excerpt === "string" && !!data.excerpt.trim()));
}

function ContextCheck({ source, includeLinked, disabled, mode, state, setState, attribution }: {
  source: ContextSource;
  includeLinked: boolean;
  disabled: boolean;
  mode: Mode;
  attribution?: "outro_trecho" | "parcial" | "incerta";
  state: ReviewState;
  setState: (next: ReviewState) => void;
}) {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const roles = mode === "papeis";

  async function check() {
    if (disabled || active.current || (state !== "idle" && state !== "error")) return;
    const controller = new AbortController();
    active.current = controller;
    setState("loading");
    try {
      const { data } = await fetchJson<{ data: ContextResult | RoleReview }>("/api/opportunities/screening", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meetingId: source.meetingId, revision: source.revision, includeLinked,
          ...(roles ? { mode } : {}) }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setState(validReview(data, mode) ? data : "error");
    } catch (error) {
      if (!controller.signal.aborted) setState(error instanceof ApiError && error.status === 409 ? "stale" : "error");
    } finally {
      active.current = null;
    }
  }

  return (
    <>
      {typeof state === "string" && state !== "stale" && (
        <>
          <span>
            {roles
              ? "Para avaliar a autoria, o TypeSafe pode receber falas completas em até uma chamada paga. Não há garantia de anonimização. Identificar o autor não confirma uma venda."
              : "Ao confirmar, você envia trechos à TypeSafe. Em conversas curtas, isso pode incluir toda a transcrição. Não há garantia de anonimização. Cada consulta pode gerar até duas chamadas pagas. A análise preserva os indícios locais e não cria negócios."}
          </span>
          <Button variant="outline" disabled={disabled} onClick={check}>
            {state === "loading" ? "Consultando…" : roles ? "Conferir autoria com IA" : "Conferir contexto com IA"}
          </Button>
        </>
      )}
      <div role="status" aria-atomic="true">
        {state === "loading" && "A IA está analisando a conversa."}
        {typeof state === "object" && ("role" in state ? (
          <AuthorResult review={state} />
        ) : (
          <>
            <strong>Leitura da IA · {attribution === "parcial" ? "Possível pedido do cliente · autoria parcial"
              : attribution === "incerta" ? "Pedido possível com autoria em dúvida" : verdicts[state.verdict]}</strong>
            {attribution === "incerta" && <div>A análise de autoria não confirmou que essa frase veio do comprador.</div>}
            {attribution === "outro_trecho" && <div>O contexto cita outra fala. A autoria acima vale apenas para o trecho da triagem local.</div>}
            {state.verdict === "inconclusivo" && state.reason === "vigencia" && (
              <div>A frase indica uma tratativa comercial. Não ficou claro se ela continuava aberta ao final da conversa.</div>
            )}
            {"excerpt" in state && <blockquote>“{state.excerpt}”</blockquote>}
            {state.sampled && <div>A IA analisou apenas uma amostra da conversa.</div>}
          </>
        ))}
      </div>
      {state === "error" && <span role="alert">Não foi possível conferir {roles ? "a autoria" : "o contexto"} com IA. Tente novamente.</span>}
    </>
  );
}

function ContextReview({ sources, cues, includeLinked, scanning, onCheckingChange }: {
  sources: ContextSource[];
  cues: ScreeningPage["data"];
  includeLinked: boolean;
  scanning: boolean;
  onCheckingChange: (checking: boolean) => void;
}) {
  const [meetingId, setMeetingId] = useState("");
  // Reiniciar ou trocar o filtro desmonta esta seção e descarta as leituras.
  const [reviews, setReviews] = useState(() => new Map<string, ReviewState>());
  const selected = sources.find(source => source.meetingId === meetingId);
  const key = selected ? `${selected.meetingId}:${selected.revision}` : "";
  const context = reviews.get(key) ?? "idle";
  const roles = reviews.get(key + ":papeis") ?? "idle";
  const stale = context === "stale" || roles === "stale";
  const busy = context === "loading" || roles === "loading";
  function updateReview(id: string, next: ReviewState) {
    setReviews(previous => new Map(previous).set(id, next));
    onCheckingChange(next === "loading");
  }
  const selectedCue = cues.find(item => item.meetingId === meetingId);
  // Cada análise pode selecionar uma fala diferente. A segunda opinião só
  // qualifica o veredito exibido quando se refere à mesma citação.
  let attribution: "outro_trecho" | "parcial" | "incerta" | undefined;
  if (selectedCue && typeof context === "object" && "excerpt" in context && typeof roles === "object" && "role" in roles) {
    if (selectedCue.excerpt !== context.excerpt) attribution = "outro_trecho";
    else if (context.verdict === "pedido") {
      if (roles.partialAuthor === "cliente") attribution = "parcial";
      else if (roles.role.author !== "cliente" || roles.role.warning) attribution = "incerta";
    }
  }
  const flagged = new Set(cues.map(item => item.meetingId));
  const localStatus = (id: string) => flagged.has(id) ? "Com indício local" : "Sem indício local";
  return (
    <section className={styles.context} aria-label="Contexto com IA">
      <label htmlFor="screening-source">Contexto com IA (opcional)</label>
      <select className="ds-input" id="screening-source" value={meetingId} disabled={busy}
        onChange={event => setMeetingId(event.target.value)}>
        <option value="">Escolha uma conversa verificada</option>
        {sources.map(source => (
          <option key={source.meetingId} value={source.meetingId}>
            {source.title || "Conversa sem título"} · {formatCalendarDate(source.date, { dateStyle: "short" })}
            {" · "}{localStatus(source.meetingId)}
          </option>
        ))}
      </select>
      {selected && (
        <>
          <div>
            <a href={`/conversas/${encodeURIComponent(selected.meetingId)}`} target="_blank" rel="noopener noreferrer" title="Abrir em nova aba">
              {selected.title || "Abrir conversa selecionada"}
            </a>
            {" · "}{localStatus(meetingId)}
            {" · "}{selected.linked ? "Com negócio vinculado" : "Sem negócio vinculado"}
          </div>
          {stale ? <span role="alert">A fonte mudou. Reinicie a triagem para atualizar as conversas.</span> : (
            <>
              {selectedCue && (
                <>
                  <blockquote>{selectedCue.excerpt}</blockquote>
                  <ContextCheck key={key + ":papeis"} source={selected} includeLinked={includeLinked} mode="papeis"
                    disabled={scanning || busy} state={roles} setState={next => updateReview(key + ":papeis", next)} />
                </>
              )}
              <ContextCheck key={key} source={selected} includeLinked={includeLinked} mode="contexto"
                attribution={attribution}
                disabled={scanning || busy} state={context} setState={next => updateReview(key, next)} />
            </>
          )}
        </>
      )}
    </section>
  );
}

export function CommercialScreening({ hidden }: { hidden: boolean }) {
  const [open, setOpen] = useState(false);
  const [includeLinked, setIncludeLinked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [results, setResults] = useState<ScreeningPage | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function scan(previous: ScreeningPage | null, linked: boolean) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setStatus("loading");
    if (!previous) setResults(null);

    const query = new URLSearchParams();
    if (linked) query.set("includeLinked", "true");
    if (previous?.nextCursor) query.set("cursor", previous.nextCursor);
    const url = "/api/opportunities/screening" + (query.size ? "?" + query : "");
    try {
      const page = await fetchJson<ScreeningPage>(url, { signal: controller.signal, cache: "no-store" });
      if (controller.signal.aborted) return;
      const cues = new Map(previous?.data.map(item => [item.meetingId, item]));
      const sources = new Map(previous?.contextSources?.map(source => [source.meetingId, source]));
      for (const source of page.contextSources ?? []) {
        // Uma nova revisão pode ter perdido o sinal da página anterior.
        cues.delete(source.meetingId);
        sources.set(source.meetingId, source);
      }
      for (const item of page.data) cues.set(item.meetingId, item);
      setResults({
        data: Array.from(cues.values()),
        contextSources: page.contextSources ? Array.from(sources.values()) : undefined,
        scanned: (previous?.scanned ?? 0) + page.scanned,
        nextCursor: page.nextCursor,
      });
      setStatus("idle");
    } catch {
      if (!controller.signal.aborted) setStatus("error");
    }
  }

  function toggle() {
    if (open) {
      active.current?.abort();
      setStatus("idle");
    } else if (!results) {
      void scan(null, includeLinked);
    }
    setOpen(!open);
  }

  const loading = status === "loading";
  const complete = results?.nextCursor === null;
  return (
    <section hidden={hidden} className={`ds-card ${styles.panel}`} aria-label="Triagem de conversas">
      <button className={styles.toggle} type="button" aria-expanded={open} aria-controls="commercial-screening" onClick={toggle}>
        Triagem de conversas
        <ChevronDown size={18} aria-hidden="true" />
      </button>
      <div id="commercial-screening" hidden={!open}>
        <p>
          A triagem local busca indícios comerciais em até 25 conversas por vez, sem IA nem cadastro.
          Confira quem falou e o contexto antes de concluir que há intenção de compra.
        </p>
        <div className={styles.controls}>
          <label>
            <input
              type="checkbox"
              disabled={checking}
              checked={includeLinked}
              onChange={event => {
                const checked = event.target.checked;
                setIncludeLinked(checked);
                void scan(null, checked);
              }}
            />
            Incluir conversas com negócio vinculado
          </label>
          <Button variant="ghost" size="sm" disabled={loading || checking} onClick={() => void scan(null, includeLinked)}>
            Reiniciar triagem
          </Button>
        </div>
        <p role="status" aria-atomic="true">
          {results && (
            <>
              {results.scanned} {results.scanned === 1 ? "conversa verificada" : "conversas verificadas"}
              {" · "}{results.data.length} {results.data.length === 1 ? "indício" : "indícios"}
              {complete ? " · Triagem concluída" : ""}
            </>
          )}
          {loading && (results ? " · " : "")}
          {loading && "Verificando conversas…"}
        </p>
        {results && results.data.length > 0 && (
          <ul className={styles.results}>
            {results.data.map(item => (
              <li key={item.meetingId}>
                <strong>{signalLabel(item)}</strong>
                {" · "}{item.linked ? "Com negócio vinculado" : "Sem negócio vinculado"}
                <Attribution role={item.role} />
                <blockquote>{item.excerpt}</blockquote>
                <a href={`/conversas/${encodeURIComponent(item.meetingId)}`} target="_blank" rel="noopener noreferrer" title="Abrir em nova aba">
                  {item.title || "Abrir conversa"}
                </a>
                {" · "}{formatCalendarDate(item.date, { dateStyle: "short" })}
              </li>
            ))}
          </ul>
        )}
        {results?.contextSources && results.contextSources.length > 0 && (
          <ContextReview sources={results.contextSources} cues={results.data} includeLinked={includeLinked}
            scanning={loading} onCheckingChange={setChecking} />
        )}
        {status === "error" && <p role="alert">Não foi possível verificar este lote de conversas.</p>}
        {!complete && (
          <Button variant="outline" disabled={loading || checking} onClick={() => void scan(results, includeLinked)}>
            {status === "error" ? "Tentar novamente" : "Verificar mais conversas"}
          </Button>
        )}
      </div>
    </section>
  );
}
