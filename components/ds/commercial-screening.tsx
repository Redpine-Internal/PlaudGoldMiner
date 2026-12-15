"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ds/Button";
import styles from "@/components/ds/commercial-screening.module.css";
import { ApiError, fetchJson } from "@/lib/http";
import { formatCalendarDate } from "@/lib/presentation/calendar-date";
import type { ContextResult } from "@/lib/qualification/contextual";

interface Conversation {
  meetingId: string;
  title: string | null;
  date: string | null;
  linked: boolean;
}

type ContextSource = Conversation & { revision: string };

interface ScreeningPage {
  data: Array<Conversation & { cue: "pedido" | "mencao"; excerpt: string }>;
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

type ReviewState = "idle" | "loading" | "error" | "stale" | ContextResult;

function ContextCheck({ source, includeLinked, scanning, state, setState }: {
  source: ContextSource;
  includeLinked: boolean;
  scanning: boolean;
  state: ReviewState;
  setState: (next: ReviewState) => void;
}) {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function check() {
    if (scanning || active.current || (state !== "idle" && state !== "error")) return;
    const controller = new AbortController();
    active.current = controller;
    setState("loading");
    try {
      const { data } = await fetchJson<{ data: ContextResult }>("/api/opportunities/screening", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meetingId: source.meetingId, revision: source.revision, includeLinked }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!data || !Object.hasOwn(verdicts, data.verdict) || typeof data.sampled !== "boolean") {
        setState("error");
        return;
      }
      const needsExcerpt = data.verdict === "pedido" || data.verdict === "negociacao" ||
        (data.verdict === "inconclusivo" && data.reason === "vigencia");
      if (needsExcerpt !== ("excerpt" in data) ||
          ("excerpt" in data && (typeof data.excerpt !== "string" || !data.excerpt.trim()))) {
        setState("error");
        return;
      }
      setState(data);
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
            Ao confirmar, você envia trechos à TypeSafe. Em conversas curtas, isso pode incluir toda a transcrição.
            Não há garantia de anonimização. Cada consulta pode gerar até duas chamadas pagas.
            A análise preserva os indícios locais e não cria negócios.
          </span>
          <Button variant="outline" disabled={scanning || state === "loading"} onClick={check}>
            {state === "loading" ? "Consultando…" : "Conferir contexto com IA"}
          </Button>
        </>
      )}
      <div role="status" aria-atomic="true">
        {state === "loading" && "A IA está analisando a conversa."}
        {typeof state === "object" && (
          <>
            <strong>Leitura da IA · {verdicts[state.verdict]}</strong>
            {state.verdict === "inconclusivo" && state.reason === "vigencia" && (
              <div>A frase indica uma tratativa comercial. Não ficou claro se ela continuava aberta ao final da conversa.</div>
            )}
            {"excerpt" in state && <blockquote>“{state.excerpt}”</blockquote>}
            {state.sampled && <div>A IA analisou apenas uma amostra da conversa.</div>}
          </>
        )}
      </div>
      {state === "stale" && <span role="alert">A fonte mudou. Reinicie a triagem para atualizar as conversas.</span>}
      {state === "error" && <span role="alert">Não foi possível conferir o contexto com IA. Tente novamente.</span>}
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
  const state = reviews.get(key) ?? "idle";
  function updateReview(next: ReviewState) {
    setReviews(previous => new Map(previous).set(key, next));
    onCheckingChange(next === "loading");
  }
  const flagged = new Set(cues.map(item => item.meetingId));
  const localStatus = (id: string) => flagged.has(id) ? "Com indício local" : "Sem indício local";
  return (
    <section className={styles.context} aria-label="Contexto com IA">
      <label htmlFor="screening-source">Contexto com IA (opcional)</label>
      <select className="ds-input" id="screening-source" value={meetingId} disabled={state === "loading"}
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
          <ContextCheck key={key} source={selected} includeLinked={includeLinked}
            scanning={scanning} state={state} setState={updateReview} />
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
      for (const source of page.contextSources ?? []) sources.set(source.meetingId, source);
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
        {results?.contextSources && results.contextSources.length > 0 && (
          <ContextReview sources={results.contextSources} cues={results.data} includeLinked={includeLinked}
            scanning={loading} onCheckingChange={setChecking} />
        )}
        {results && results.data.length > 0 && (
          <ul className={styles.results}>
            {results.data.map(item => (
              <li key={item.meetingId}>
                <strong>{item.cue === "pedido" ? "Possível pedido" : "Menção a conferir"}</strong>
                {" · "}{item.linked ? "Com negócio vinculado" : "Sem negócio vinculado"}
                <blockquote>{item.excerpt}</blockquote>
                <a href={`/conversas/${encodeURIComponent(item.meetingId)}`} target="_blank" rel="noopener noreferrer" title="Abrir em nova aba">
                  {item.title || "Abrir conversa"}
                </a>
                {" · "}{formatCalendarDate(item.date, { dateStyle: "short" })}
              </li>
            ))}
          </ul>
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
