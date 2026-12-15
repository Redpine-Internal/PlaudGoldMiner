// Typed client for the real Plaud Developer API (https://platform.plaud.ai/developer/api).
// Auth is handled by lib/plaud/tokens.ts (reuses the MCP OAuth tokens, auto-refresh).
//
// Endpoints (verified live):
//   GET /open/third-party/users/current
//   GET /open/third-party/files/?page=&page_size=   (page_size >= 10)
//   GET /open/third-party/files/{id}

import { setTimeout as delay } from 'node:timers/promises';
import { getAccessToken, PlaudAuthError } from '@/lib/plaud/tokens';

const API_BASE = process.env.PLAUD_API_BASE || 'https://platform.plaud.ai/developer/api';
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;
const MAX_RATE_LIMIT_RETRIES = 3;

function rateLimitWaitMs(response: Response): number {
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.ceil(retryAfter * 1000);
  }
  return DEFAULT_RATE_LIMIT_WAIT_MS;
}

/** A recording as returned by the files list endpoint. `duration` is in milliseconds. */
export interface PlaudFile {
  id: string;
  name: string;
  created_at: string;
  serial_number?: string;
  start_at: string;
  duration: number;
  updated_at?: string;
}

export interface PlaudFilesPage {
  data: PlaudFile[];
  page: number;
  page_size: number;
}

/** Preserva o status HTTP para as rotas distinguirem ausência de falha do serviço. */
export class PlaudApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'PlaudApiError';
  }
}

async function plaudFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const signal = init?.signal ?? AbortSignal.timeout(85_000);
  const token = await getAccessToken();
  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal,
      headers: { Authorization: `Bearer ${token}`, ...(init?.headers || {}) },
    });
    if (res.status === 401) {
      throw new PlaudAuthError('Plaud recusou o token (401). Reautentique o MCP do Plaud.');
    }
    if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
      await delay(rateLimitWaitMs(res), undefined, { signal });
      continue;
    }
    if (!res.ok) {
      throw new PlaudApiError(res.status, `O Plaud respondeu HTTP ${res.status}.`);
    }
    return (await res.json()) as T;
  }
  throw new PlaudApiError(429, `Plaud API ${path} excedeu o limite de requisições.`);
}

/** List recordings. Plaud requires page_size >= 10. */
export async function listFiles(page = 1, pageSize = 20): Promise<PlaudFilesPage> {
  const size = Math.max(10, pageSize);
  const j = await plaudFetch<{ data: PlaudFile[]; page: number; page_size: number }>(
    `/open/third-party/files/?page=${page}&page_size=${size}`
  );
  return { data: j.data ?? [], page: j.page ?? page, page_size: j.page_size ?? size };
}

/** A raw segment inside a recording's source_list / note_list. */
export interface PlaudSegment {
  data_id?: string;
  data_type?: string;
  data_title?: string;
  data_content?: string;
  data_link?: string;
}

export interface PlaudFileDetail extends PlaudFile {
  presigned_url?: string | null;
  source_list?: PlaudSegment[];
  note_list?: PlaudSegment[];
}

/** Fetch full detail for a single recording (transcript/summary segments live here). */
export async function getFile(id: string, signal?: AbortSignal): Promise<PlaudFileDetail> {
  return plaudFetch<PlaudFileDetail>(`/open/third-party/files/${encodeURIComponent(id)}`, { signal });
}

export type ArtifactStatus = 'available' | 'absent' | 'unavailable';
export type ArtifactState = Record<'transcript' | 'summary' | 'topics', ArtifactStatus>;

/** Um 503 não é evidência de que o resumo não existe. */
async function readSegment(seg: PlaudSegment | undefined, signal: AbortSignal) {
  if (seg?.data_content?.trim()) return { status: 'available', text: seg.data_content } as const;
  if (!seg?.data_link) return { status: 'absent', text: '' } as const;
  try {
    const res = await fetch(seg.data_link, { signal });
    if (res.ok) {
      const text = await res.text();
      return { status: text.trim() ? 'available' : 'absent', text } as const;
    }
  } catch {
    // A próxima reconciliação pode recuperar só os artefatos que faltaram.
  }
  return { status: 'unavailable', text: '' } as const;
}

// Real Plaud segment data_types (observed live):
//   transaction   -> transcript: JSON array of speech segments [{content, ...}]
//   outline       -> topics:     JSON array of [{start_time, end_time, topic}]
//   auto_sum_note -> summary:     Markdown text (use as-is)
//   mark_memo     -> highlight markers (ignored — not body text)
const SEG = { transaction: 'transaction', outline: 'outline', autoSum: 'auto_sum_note' } as const;

function findSeg(list: PlaudSegment[] | undefined, type: string): PlaudSegment | undefined {
  return (list ?? []).find((s) => s.data_type === type);
}

/**
 * transaction content é um array JSON de trechos de fala, cada um com o falante
 * que o Plaud identificou: `[{content, speaker, start_time, end_time}]`.
 *
 * O falante é preservado como prefixo `Speaker N: ` na linha. Antes só o
 * `content` era aproveitado, e a transcrição virava texto corrido — o que
 * impede distinguir quem relatou o quê. Numa consultoria isso é a diferença
 * entre o cliente descrevendo a própria dor e o consultor perguntando sobre
 * ela, que são sinais opostos para a mineração.
 *
 * Trechos consecutivos do mesmo falante são unidos numa linha só: a alternância
 * é o que importa, e um turno picado em cinco linhas não acrescenta nada.
 */
function parseTranscript(raw: string): string {
  try {
    const arr = JSON.parse(raw) as Array<{ content?: string; speaker?: string | number }>;
    if (!Array.isArray(arr)) return raw;

    const turnos: Array<{ quem: string | null; texto: string }> = [];
    for (const s of arr) {
      const texto = (s?.content ?? '').trim();
      if (!texto) continue;
      // `speaker` pode vir como número; normaliza para rótulo estável.
      const bruto = s?.speaker;
      const quem =
        bruto === undefined || bruto === null || bruto === ''
          ? null
          : typeof bruto === 'number'
            ? `Speaker ${bruto}`
            : String(bruto).trim();

      const anterior = turnos[turnos.length - 1];
      // Só funde quando há falante identificado e é o mesmo. Sem falante não há
      // como saber se dois trechos são o mesmo turno, e fundi-los colaria falas
      // de pessoas diferentes num parágrafo só — pior que a quebra original.
      if (quem !== null && anterior && anterior.quem === quem) {
        anterior.texto += ` ${texto}`;
      } else {
        turnos.push({ quem, texto });
      }
    }

    return turnos
      .map((t) => (t.quem ? `${t.quem}: ${t.texto}` : t.texto))
      .join('\n\n');
  } catch {
    return raw;
  }
}

/** outline content is a JSON array of {topic}; return the unique topic labels. */
function parseTopics(raw: string): string[] {
  try {
    const arr = JSON.parse(raw) as Array<{ topic?: string }>;
    if (!Array.isArray(arr)) return [];
    const topics = arr.map((o) => (o?.topic ?? '').trim()).filter(Boolean);
    return [...new Set(topics)];
  } catch {
    return [];
  }
}

/**
 * Build a normalized detail with transcript + summary + topics pulled from the
 * recording's real segments. Empty strings/arrays mean Plaud hasn't produced
 * that artifact yet (audio-only recording), which the UI surfaces honestly.
 */
export async function getFileContent(id: string, retry?: ArtifactState): Promise<{
  file: PlaudFileDetail;
  transcript: string;
  summary: string;
  topics: string[];
  artifacts: ArtifactState;
}> {
  const signal = AbortSignal.timeout(85_000);
  const file = await getFile(id, signal);
  const sources = file.source_list ?? [];
  const notes = file.note_list ?? [];

  const txSeg = findSeg(sources, SEG.transaction);
  const olSeg = findSeg(sources, SEG.outline);
  // Uma anotação manual não é o resumo da gravação.
  const sumSeg =
    findSeg(notes, SEG.autoSum) ??
    notes.find((n) => (n.data_type ?? '').toLowerCase().includes('sum'));

  const read = (kind: keyof ArtifactState, seg?: PlaudSegment) =>
    retry && retry[kind] !== 'unavailable'
      ? { status: retry[kind], text: '' }
      : readSegment(seg, signal);
  const [tx, outline, summary] = await Promise.all([
    read('transcript', txSeg), read('topics', olSeg), read('summary', sumSeg),
  ]);
  const transcript = tx.text ? parseTranscript(tx.text) : '';
  const topics = outline.text ? parseTopics(outline.text) : [];
  return {
    file, transcript, summary: summary.text.trim(), topics,
    artifacts: {
      transcript: tx.text && tx.status === 'available' && !transcript.trim() ? 'absent' : tx.status,
      summary: summary.status,
      topics: outline.text && outline.status === 'available' && !topics.length ? 'absent' : outline.status,
    },
  };
}

/** Whether Plaud tokens are available at all (used by the settings status UI). */
export async function isPlaudConnected(): Promise<boolean> {
  try {
    await getAccessToken();
    return true;
  } catch {
    return false;
  }
}

/** Exposto só para teste: a montagem da transcrição é a parte com regra. */
export const __testing = { parseTranscript };
