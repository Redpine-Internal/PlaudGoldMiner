"use client";
import { useState, type MouseEventHandler } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { Button } from '@/components/ds/Button';
import { fetchJson } from '@/lib/http';
import { QUESTIONS, type Qualification } from '@/lib/qualification/engine';
import { qualificationLabel } from '@/lib/qualification/presentation';

type Preview = {
  meetingId: string; sourceTitle: string | null; revision: string; result: Qualification | null;
};

export function QualificationPanel({ id, followSource }: {
  id: string; followSource: MouseEventHandler<HTMLAnchorElement>;
}) {
  const url = `/api/opportunities/${encodeURIComponent(id)}/qualification`;
  const { data, error, mutate } = useSWR<{ enabled: boolean; data: Preview | null }>(url, fetchJson);
  const { mutate: refresh } = useSWRConfig();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  if (error) return <div role="alert">Falha ao consultar a qualificação. <Button variant="link" onClick={() => void mutate()}>Tentar novamente</Button></div>;
  if (!data?.enabled) return null;
  const source = data.data;
  if (!source) return <p>Sem transcrição elegível para qualificação.</p>;
  const { meetingId, sourceTitle, result, revision } = source;
  async function run() {
    setFailure('');
    setBusy(true);
    try {
      const response = await fetchJson<{ data: Preview }>(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision }),
      });
      await mutate({ enabled: true, data: response.data }, { revalidate: false });
      void refresh(key => typeof key === 'string' && (key.startsWith('/api/opportunities?') ||
        key.startsWith('/api/opportunities/themes') || key.endsWith('/opportunities') || key === '/api/dashboard'));
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Não foi possível qualificar.');
      void mutate();
    } finally { setBusy(false); }
  }
  return <section aria-label="Qualificação comercial" style={{ overflowWrap: 'anywhere', flexShrink: 0 }}>
    <h3 style={{ fontSize: 16, margin: 0 }}>Qualificação comercial</h3>
    <p>A avaliação considera somente a conversa <a href={`/conversas/${encodeURIComponent(meetingId)}`}
      onClick={followSource}>{sourceTitle || 'de origem'}</a>.</p>
    <p role="status">{busy ? 'Analisando a conversa…' : result ?
      qualificationLabel({ ...result, meetingId }) : 'Aguardando avaliação'}</p>
    {result ? <>
      {result.sampled && <p>A IA avaliou uma seleção de frases da transcrição.</p>}
      <details>
        <summary>Conferir evidências da IA</summary>
        <p>Uma resposta sem trecho significa que o fato não foi confirmado. O resultado não estima a chance de venda.</p>
        <dl>{Object.entries(result.answers).map(([code, text]) =>
          <div key={code}>
            <dt><strong>{code === 'G2_other' ? 'Outra fala do diálogo' : QUESTIONS[code]}</strong></dt>
            <dd style={{ margin: '4px 0 12px', whiteSpace: 'pre-wrap' }}>“{text}”</dd>
          </div>)}</dl>
      </details>
    </> : <Button variant="outline" size="sm" disabled={busy} onClick={run}>Qualificar com IA</Button>}
    {failure && <p role="alert">{failure}</p>}
  </section>;
}
