import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { isSourceType, sourceIsEligible } from '@/app/api/enrichment/source';

const FIELDS = `id, source_type AS "sourceType", source_id AS "sourceId",
  interesting, notes, edit_version AS "version", text_override AS "textOverride",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

interface EnrichmentRow {
  id: string;
  sourceType: string;
  sourceId: string;
  interesting: boolean;
  notes: string | null;
  textOverride: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ReferenceRow {
  id: string;
  kind: string;
  title: string | null;
  url: string;
  state: string;
  createdAt: string;
}

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const sourceType = sp.get('sourceType');
    const sourceId = sp.get('sourceId');
    if (!isSourceType(sourceType) || !sourceId) {
      return NextResponse.json({ error: 'sourceType e sourceId são obrigatórios' }, { status: 400 });
    }
    if (!(await sourceIsEligible(sourceType, sourceId))) {
      if (sp.get('editing') === 'true') {
        return NextResponse.json({ error: 'Esta origem saiu da mineração.' }, { status: 409 });
      }
      return NextResponse.json({ data: null });
    }
    const enrich = await pool.query<EnrichmentRow>(
      `SELECT ${FIELDS} FROM app_idea_enrichment WHERE source_type = $1 AND source_id = $2`,
      [sourceType, sourceId]
    );
    if (!enrich.rows.length) {
      return NextResponse.json({ data: null });
    }
    const row = enrich.rows[0];
    const refs = await pool.query<ReferenceRow>(
      `SELECT id, kind, title,
              CASE WHEN kind = 'image' THEN '/api/enrichment/reference?id=' || id::text ELSE url END AS url,
              storage_state AS state, created_at AS "createdAt"
       FROM app_idea_enrichment_reference WHERE enrichment_id = $1 ORDER BY created_at ASC`,
      [row.id]
    );
    return NextResponse.json({ data: { ...row, references: refs.rows } });
  } catch {
    console.error('Falha de leitura do enriquecimento');
    return NextResponse.json({ error: 'Failed to read enrichment' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const { sourceType, sourceId, interesting, notes, textOverride } = body ?? {};
    if (!isSourceType(sourceType) || typeof sourceId !== 'string' || !sourceId) {
      return NextResponse.json({ error: 'sourceType e sourceId são obrigatórios' }, { status: 400 });
    }
    if (!(await sourceIsEligible(sourceType, sourceId))) {
      return NextResponse.json(
        { error: 'Esta origem está fora da mineração e não pode ser marcada como assunto de interesse.' },
        { status: 409 }
      );
    }
    if (sourceType === 'content' && textOverride !== undefined) {
      return NextResponse.json({ error: 'Salve o texto no editor de conteúdo.' }, { status: 409 });
    }
    const editing = typeof notes === 'string' || typeof textOverride === 'string';
    if (editing && (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0)) {
      return NextResponse.json({ error: 'Atualize a ideia antes de editar.' }, { status: 428 });
    }
    const result = await pool.query<EnrichmentRow>(
      `INSERT INTO app_idea_enrichment (id, source_type, source_id, interesting, notes, text_override, edit_version)
       VALUES ($1, $2, $3, COALESCE($4, false), $5, $6, CASE WHEN $7 THEN 1 ELSE 0 END)
       ON CONFLICT (source_type, source_id) DO UPDATE SET
         interesting = COALESCE($4, app_idea_enrichment.interesting),
         notes = COALESCE($5, app_idea_enrichment.notes),
         text_override = COALESCE($6, app_idea_enrichment.text_override),
         edit_version = app_idea_enrichment.edit_version + CASE WHEN $7 THEN 1 ELSE 0 END,
         updated_at = now()
       WHERE NOT $7 OR app_idea_enrichment.edit_version=$8
       RETURNING ${FIELDS}`,
      [
        crypto.randomUUID(),
        sourceType,
        sourceId,
        typeof interesting === 'boolean' ? interesting : null,
        typeof notes === 'string' ? notes : null,
        typeof textOverride === 'string' ? textOverride : null,
        editing, editing ? body.expectedVersion : null,
      ]
    );
    if (!result.rows.length) return NextResponse.json({
      error: 'Outra edição já foi salva. Copie seu texto e reabra a ideia para comparar.',
    }, { status: 409 });
    return NextResponse.json({ data: result.rows[0] });
  } catch {
    console.error('Falha ao salvar enriquecimento');
    return NextResponse.json({ error: 'Failed to save enrichment' }, { status: 500 });
  }
}
