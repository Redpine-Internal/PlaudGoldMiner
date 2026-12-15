"use client";

import { useState } from "react";
import { Button } from "@/components/ds/Button";
import type { ThemeBoardTheme } from "@/components/ds/ThemeBoard";
import { MARKET_TERMS, buildQuery, marketSummary, type MarketTerm } from "@/lib/business-themes/market";

export function marketReading(theme: ThemeBoardTheme, now: number) {
  const scanDate = Date.parse(theme.marketScannedAt ?? "");
  if (theme.marketSaturation == null || !Number.isFinite(scanDate) ||
      !theme.marketSources?.length || !theme.marketQuery || theme.marketConfidence == null ||
      !Number.isFinite(theme.marketConfidence) || theme.marketConfidence < 0 || theme.marketConfidence > 1) return null;
  return {
    label: marketSummary(theme.marketSaturation, !!theme.marketContentOnly, theme.marketBigPlayers ?? null),
    historical: scanDate > now || now - scanDate > 90 * 86_400_000,
    date: new Date(scanDate).toLocaleDateString("pt-BR", { timeZone: "UTC" }),
    confidence: Math.round(theme.marketConfidence * 100),
  };
}

export function ThemeMarket({ theme, onScan }: {
  theme: ThemeBoardTheme;
  onScan?: (id: string, term: MarketTerm) => Promise<void>;
}) {
  const [term, setTerm] = useState<MarketTerm | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now] = useState(() => Date.now());
  const reading = marketReading(theme, now);
  const consult = async () => {
    if (!term || busy || !onScan) return;
    setBusy(true);
    setError("");
    try {
      await onScan(theme.id, term);
      setTerm("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha na pesquisa.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <details style={{ font: "400 14px/22px var(--font-sans)", overflowWrap: "anywhere" }}>
      <summary style={{ cursor: "pointer", fontWeight: 500 }}>Pesquisa de mercado{reading ? ` · ${reading.date}${reading.historical ? " · histórica" : ""}` : ""}</summary>
      <div style={{ display: "grid", gap: 10, marginTop: 8, justifyItems: "start" }}>
        {reading ? (
          <div>
            <p>{reading.historical ? "Leitura histórica. Confira novamente antes de decidir. " : ""}{reading.label}</p>
            <p>{theme.marketQuery} · {reading.date} · Confiança do modelo de {reading.confidence}%</p>
            <ul>
              {theme.marketSources?.map((source, i) => (
                <li key={i}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></li>
              ))}
            </ul>
          </div>
        ) : theme.marketScannedAt ? <span>A leitura anterior não tem uma trilha de consulta completa.</span> : null}
        {onScan ? (
          <>
            <label style={{ display: "grid", gap: 6, maxWidth: "100%" }}>
              Assunto público da pesquisa
              <select style={{ minHeight: 44, maxWidth: "100%", minWidth: 0, background: "var(--background)", color: "inherit" }}
                value={term} onChange={e => setTerm(e.target.value as MarketTerm | "")} disabled={busy}>
                <option value="">Selecione um assunto</option>
                {MARKET_TERMS.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            {term ? (
              <>
                <strong>{buildQuery(term)}</strong>
                <span>A Exa recebe a consulta acima. A TypeSafe analisa o assunto e os resultados públicos. A pesquisa consome créditos.</span>
                <Button variant="outline" disabled={busy} onClick={consult}>{busy ? "Consultando…" : "Confirmar e pesquisar"}</Button>
              </>
            ) : null}
            {error ? <span role="alert">{error}</span> : null}
          </>
        ) : <span>Pesquisa indisponível. Verifique a configuração dos provedores.</span>}
      </div>
    </details>
  );
}
