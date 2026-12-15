import { NextRequest, NextResponse } from 'next/server';
import { generateObject } from 'ai';
import { azure, DEFAULT_MODEL } from '@/lib/ai/client';
import { pool } from '@/lib/db';
import {
  articleDraftSchema,
  ARTICLE_DRAFT_SYSTEM_PROMPT,
  createArticleDraftPrompt,
} from '@/lib/ai/prompts/article-draft';
import { contentIsEligibleSql, miningEligibleSql } from '@/lib/conversations/classification';

interface ContentRow {
  id: string;
  title: string;
  platform: string;
  subtype: string | null;
  theme: string;
  outline: string | null;
  draft: string | null;
  status: string;
  editorial_version: number;
}

/**
 * Gera o rascunho completo (artigo, post, carrossel ou roteiro) a
 * partir da pauta + trechos-fonte de app_content_sources. Grava em
 * app_contents.draft, marca kind='artigo_completo' e status='rascunho'.
 * A publicação continua 100% humana.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { expectedVersion } = await request.json().catch(() => null) ?? {};
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      return NextResponse.json({ error: 'Atualize o conteúdo antes de gerar o rascunho.' }, { status: 428 });
    }
    const contentRes = await pool.query<ContentRow>(
      `SELECT id, title, platform, subtype, theme, outline, draft, status, editorial_version
         FROM app_contents c
        WHERE id=$1 AND ${contentIsEligibleSql('c')}
        LIMIT 1`,
      [id]
    );
    if (contentRes.rowCount === 0) {
      return NextResponse.json({ error: 'Content not found' }, { status: 404 });
    }
    const content = contentRes.rows[0];
    if (content.editorial_version !== expectedVersion || content.status === 'descartado') {
      return NextResponse.json({ error: 'O conteúdo mudou. Atualize a lista.' }, { status: 409 });
    }

    // Pauta: outline pode ser JSON {angle, points[]} ou texto puro (legado).
    let angle: string | null = null;
    let outlinePoints: string[] = [];
    if (content.outline) {
      try {
        const parsed = JSON.parse(content.outline);
        angle = typeof parsed.angle === 'string' ? parsed.angle : null;
        outlinePoints = Array.isArray(parsed.points) ? parsed.points : [];
      } catch {
        outlinePoints = [content.outline];
      }
    }

    const sourcesRes = await pool.query<{ excerpt: string | null; conversation_title: string | null }>(
      `SELECT s.excerpt, c.title AS conversation_title
         FROM app_content_sources s
         JOIN conversations c ON c.id = s.conversation_id
        WHERE s.content_id = $1
          AND ${miningEligibleSql('c.type')}`,
      [id]
    );

    const { object } = await generateObject({
      model: azure(DEFAULT_MODEL),
      schema: articleDraftSchema,
      system: ARTICLE_DRAFT_SYSTEM_PROMPT,
      prompt: createArticleDraftPrompt({
        platform: content.platform,
        subtype: content.subtype,
        theme: content.theme,
        title: content.title,
        angle,
        outlinePoints,
        sources: sourcesRes.rows.map((r) => ({
          conversationTitle: r.conversation_title,
          excerpt: r.excerpt,
        })),
      }),
    });

    // Rede de segurança da regra "sem travessões" no conteúdo externo.
    const body = object.body.replace(/—/g, ',');
    const title = object.title.replace(/—/g, ',');

    const draft = `# ${title}\n\n${body}`;
    // Só a primeira geração grava automaticamente. Regerar devolve uma
    // alternativa para revisão, sem alterar o rascunho ou a publicação.
    const preview = content.draft !== null || content.status !== 'sugerido';
    const result = preview
      ? await pool.query(
          `SELECT editorial_version FROM app_contents c WHERE c.id=$1
             AND c.editorial_version=$2 AND c.status=$3
             AND c.draft IS NOT DISTINCT FROM $4 AND ${contentIsEligibleSql('c')}`,
          [id, expectedVersion, content.status, content.draft])
      : await pool.query(
          `UPDATE app_contents AS c SET draft=$3, kind='artigo_completo', status='rascunho',
             editorial_version=editorial_version+1 WHERE c.id=$1 AND c.editorial_version=$2
             AND c.status='sugerido' AND c.draft IS NULL AND ${contentIsEligibleSql('c')}
             RETURNING editorial_version`, [id, expectedVersion, draft]);
    if (!result.rowCount) {
      return NextResponse.json({ error: 'O conteúdo mudou durante a geração. Nenhum texto foi substituído.' }, { status: 409 });
    }
    return NextResponse.json({ data: {
      id, title, draft, preview, version: result.rows[0].editorial_version,
      status: preview ? content.status : 'rascunho',
    } });
  } catch {
    console.error('Falha ao gerar o rascunho');
    return NextResponse.json({ error: 'Não foi possível gerar o rascunho.' }, { status: 500 });
  }
}
