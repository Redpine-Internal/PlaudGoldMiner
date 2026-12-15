import { NextResponse } from 'next/server';
import { evaluate, loadSource, persist, publicSource } from '@/lib/qualification/service';
import { qualificationEnabled } from '@/lib/qualification/query';

type Context = { params: Promise<{ id: string }> };
const changed = () => NextResponse.json({ error: 'A fonte mudou. Confira a conversa e tente novamente.' }, { status: 409 });
const failed = () => NextResponse.json({ error: 'Falha ao consultar a qualificação.' }, { status: 500 });
const pending = new Map<string, ReturnType<typeof evaluate>>();

export async function GET(_request: Request, { params }: Context) {
  if (!qualificationEnabled()) return NextResponse.json({ enabled: false });
  try {
    const source = await loadSource((await params).id);
    return NextResponse.json({ enabled: true, data: source ? publicSource(source) : null });
  } catch { return failed(); }
}

export async function POST(request: Request, { params }: Context) {
  if (!qualificationEnabled()) return NextResponse.json({ error: 'Qualificação desativada.' }, { status: 403 });
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const source = await loadSource(id);
    if (!source || body?.revision !== source.revision) return changed();
    if (source.evidence) return NextResponse.json({ data: publicSource(source) });
    const key = id + '/' + source.revision;
    const job = pending.get(key) ?? evaluate(source);
    pending.set(key, job);
    try {
      const result = await job.catch(() => null);
      if (!result) return NextResponse.json({ error: 'IA indisponível. Tente novamente.' }, { status: 502 });
      const data = await persist(id, source, result);
      return data ? NextResponse.json({ data }) : changed();
    } finally {
      if (pending.get(key) === job) pending.delete(key);
    }
  } catch { return failed(); }
}
