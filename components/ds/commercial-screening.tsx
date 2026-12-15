"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ds/Button";
import styles from "@/components/ds/commercial-screening.module.css";
import { fetchJson } from "@/lib/http";
import { formatCalendarDate } from "@/lib/presentation/calendar-date";

interface ScreeningPage {
  data: Array<{
    meetingId: string;
    title: string | null;
    date: string | null;
    cue: "pedido" | "mencao";
    excerpt: string;
    linked: boolean;
  }>;
  scanned: number;
  nextCursor: string | null;
}

export function CommercialScreening({ hidden }: { hidden: boolean }) {
  const [open, setOpen] = useState(false);
  const [includeLinked, setIncludeLinked] = useState(false);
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
      for (const item of page.data) cues.set(item.meetingId, item);
      setResults({
        data: Array.from(cues.values()),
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
          Busque indícios comerciais em até 25 conversas por vez, sem IA nem cadastro.
          Confira quem falou e o contexto antes de concluir que há intenção de compra.
        </p>
        <div className={styles.controls}>
          <label>
            <input
              type="checkbox"
              checked={includeLinked}
              onChange={event => {
                const checked = event.target.checked;
                setIncludeLinked(checked);
                void scan(null, checked);
              }}
            />
            Incluir conversas com negócio vinculado
          </label>
          <Button variant="ghost" size="sm" disabled={loading} onClick={() => void scan(null, includeLinked)}>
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
          <Button variant="outline" disabled={loading} onClick={() => void scan(results, includeLinked)}>
            {status === "error" ? "Tentar novamente" : "Verificar mais conversas"}
          </Button>
        )}
      </div>
    </section>
  );
}
