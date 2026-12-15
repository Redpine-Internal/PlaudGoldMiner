import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { uploadImage } from '@/lib/supabaseStorage';
import { ensureEnrichmentId, isSourceType, sourceIsEligible } from '@/app/api/enrichment/source';

const MAX_BYTES = 5 * 1024 * 1024;

async function imageExtension(file: File) {
  const head = Buffer.from(await file.slice(0, 12).arrayBuffer());
  if (file.type === 'image/png' && head.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (file.type === 'image/jpeg' && head.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (file.type === 'image/gif' && /^GIF8[79]a/.test(head.toString('ascii'))) return 'gif';
  if (file.type === 'image/webp' && head.subarray(0, 4).toString() === 'RIFF' && head.subarray(8).toString() === 'WEBP') return 'webp';
  return null;
}

export async function POST(request: NextRequest) {
  try {
    if (Number(request.headers.get('content-length')) > MAX_BYTES + 65536) {
      return NextResponse.json({ error: 'A imagem excede 5 MB.' }, { status: 413 });
    }
    const form = await request.formData().catch(() => null);
    const sourceType = form?.get('sourceType');
    const sourceId = form?.get('sourceId');
    const file = form?.get('file');
    if (!isSourceType(sourceType) || typeof sourceId !== 'string' || !/^[\w:-]{1,160}$/.test(sourceId) ||
        !(file instanceof File) || !file.size || file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'Confira a origem e envie uma imagem de até 5 MB.' }, { status: 400 });
    }
    const extension = await imageExtension(file);
    if (!extension) return NextResponse.json({ error: 'Imagem inválida.' }, { status: 400 });
    if (!await sourceIsEligible(sourceType, sourceId)) {
      return NextResponse.json({ error: 'Origem indisponível.' }, { status: 404 });
    }

    // Reserve o vínculo antes de tocar no Storage. Se o processo cair, o
    // próximo GET mostra o envio pendente com opções de recuperar ou limpar.
    const enrichmentId = await ensureEnrichmentId(sourceType, sourceId);
    const id = crypto.randomUUID();
    const path = `enrichment/${sourceType}/${sourceId}/${id}.${extension}`;
    const url = `/api/enrichment/reference?id=${id}`;
    const title = file.name.slice(0, 180);
    await pool.query(
      `INSERT INTO app_idea_enrichment_reference
         (id, enrichment_id, kind, title, url, storage_path, storage_state)
       VALUES ($1, $2, 'image', $3, $4, $5, 'pending')`, [id, enrichmentId, title, url, path]);
    await uploadImage(path, file);
    const saved = await pool.query(
      `UPDATE app_idea_enrichment_reference SET storage_state='ready'
        WHERE id=$1 AND storage_state='pending'`, [id]);
    if (saved.rowCount !== 1) throw new Error('Vínculo indisponível.');
    return NextResponse.json({ data: { id, kind: 'image', title, url, state: 'ready' } }, { status: 201 });
  } catch {
    return NextResponse.json({
      error: 'Falha ao concluir o envio. Reabra a ideia para conferir os anexos pendentes.',
    }, { status: 502 });
  }
}
