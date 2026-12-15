import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { signedImage, removeObject } from '@/lib/supabaseStorage';
import { ensureEnrichmentId, isSourceType, sourceIsEligible } from '@/app/api/enrichment/source';

interface Reference {
  id: string;
  kind: string;
  path: string | null;
  state: 'pending' | 'ready' | 'removing';
  sourceType: string;
  sourceId: string;
  recent: boolean;
}

// A sessão é validada pelo middleware. A permissão da origem é reavaliada
// em toda leitura, recuperação e remoção, inclusive para registros antigos.
async function lookup(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'Informe a referência.' }, { status: 400 });
  if (!/^[a-f0-9-]{36}$/i.test(id)) return NextResponse.json({ error: 'Referência inválida.' }, { status: 400 });
  const { rows: [ref] } = await pool.query<Reference>(
    `SELECT r.id, r.kind, r.storage_path AS path, r.storage_state AS state,
            e.source_type AS "sourceType", e.source_id AS "sourceId",
            r.created_at > now() - interval '15 minutes' AS recent
       FROM app_idea_enrichment_reference r
       JOIN app_idea_enrichment e ON e.id = r.enrichment_id WHERE r.id=$1`, [id]);
  if (!ref || !isSourceType(ref.sourceType) || !await sourceIsEligible(ref.sourceType, ref.sourceId)) {
    return NextResponse.json({ error: 'Referência indisponível.' }, { status: 404 });
  }
  if (ref.kind === 'image') {
    const prefix = `enrichment/${ref.sourceType}/${ref.sourceId}/`;
    if (!/^[\w:-]{1,160}$/.test(ref.sourceId) || !ref.path?.startsWith(prefix) ||
        !/^[a-f0-9-]{36}[-.][\w.-]+$/i.test(ref.path.slice(prefix.length))) {
      return NextResponse.json({ error: 'O caminho da imagem requer revisão.' }, { status: 409 });
    }
  }
  return ref;
}

export async function GET(request: NextRequest) {
  try {
    const ref = await lookup(request);
    if (ref instanceof Response) return ref;
    if (ref.kind !== 'image' || ref.state !== 'ready') {
      return NextResponse.json({ error: 'Imagem indisponível.' }, { status: 404 });
    }
    return NextResponse.redirect(await signedImage(ref.path!), {
      status: 307, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
    });
  } catch {
    return NextResponse.json({ error: 'Não foi possível carregar a imagem.' }, { status: 502 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { sourceType, sourceId, kind, title, url, storagePath } = await request.json().catch(() => null) ?? {};
    if (!isSourceType(sourceType) || typeof sourceId !== 'string' || !sourceId ||
        kind !== 'link' || storagePath != null || typeof url !== 'string' ||
        !URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) {
      return NextResponse.json({ error: 'Informe a origem e um endereço HTTP ou HTTPS válido.' }, { status: 400 });
    }
    if (!await sourceIsEligible(sourceType, sourceId)) {
      return NextResponse.json({ error: 'Origem indisponível.' }, { status: 404 });
    }
    const enrichmentId = await ensureEnrichmentId(sourceType, sourceId);
    const result = await pool.query(
      `INSERT INTO app_idea_enrichment_reference (id, enrichment_id, kind, title, url)
       VALUES ($1, $2, 'link', $3, $4)
       RETURNING id, kind, title, url, storage_state AS state, created_at AS "createdAt"`,
      [crypto.randomUUID(), enrichmentId, typeof title === 'string' ? title : null, url.trim()]);
    return NextResponse.json({ data: result.rows[0] }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'Falha ao adicionar referência.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ref = await lookup(request);
    if (ref instanceof Response) return ref;
    if (ref.kind !== 'image' || ref.state !== 'pending') {
      return NextResponse.json({ error: 'Referência não está pendente.' }, { status: 409 });
    }
    await signedImage(ref.path!);
    const updated = await pool.query(
      `UPDATE app_idea_enrichment_reference SET storage_state='ready'
       WHERE id=$1 AND storage_state='pending' RETURNING id`, [ref.id]);
    if (!updated.rowCount) return NextResponse.json({ error: 'A referência mudou.' }, { status: 409 });
    return NextResponse.json({ data: { id: ref.id } });
  } catch {
    return NextResponse.json({ error: 'Imagem indisponível. Confirme o envio ou remova a pendência.' }, { status: 502 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ref = await lookup(request);
    if (ref instanceof Response) return ref;
    if (ref.kind === 'image') {
      if (ref.state === 'pending' && ref.recent) {
        return NextResponse.json({ error: 'Envio recente. Aguarde 15 minutos antes de limpar a pendência.' }, { status: 409 });
      }
      const claim = await pool.query(
        `UPDATE app_idea_enrichment_reference SET storage_state='removing'
         WHERE id=$1 AND storage_state=$2`, [ref.id, ref.state]);
      if (!claim.rowCount) return NextResponse.json({ error: 'A referência mudou.' }, { status: 409 });
      await removeObject(ref.path!);
    }
    await pool.query('DELETE FROM app_idea_enrichment_reference WHERE id=$1', [ref.id]);
    return NextResponse.json({ data: { id: ref.id } });
  } catch {
    return NextResponse.json({ error: 'Falha ao remover referência. Tente novamente.' }, { status: 502 });
  }
}
