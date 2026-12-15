import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { collectionPagination, collectionSearch, foldedSearchSql, statusCounts } from '@/lib/collection-query';

interface ProjectRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  sourceType: string | null;
  sourceId: string | null;
  createdAt: string;
}

const PROJECT_FIELDS = `id, title, description, status,
  source_type AS "sourceType", source_id AS "sourceId", created_at AS "createdAt"`;

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const { limit, offset } = collectionPagination(searchParams);
    const filters: string[] = [];
    const values: string[] = [];
    const status = searchParams.get('status');
    const sourceType = searchParams.get('sourceType');
    const sourceId = searchParams.get('sourceId');

    if (sourceType && sourceId) {
      values.push(sourceType, sourceId);
      filters.push(`source_type = $${values.length - 1} AND source_id = $${values.length}`);
    }
    const search = searchParams.get('search')?.trim();
    if (search) {
      values.push(collectionSearch(search));
      filters.push(`${foldedSearchSql('title')} LIKE $${values.length}`);
    }
    const baseWhere = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const baseValues = [...values];
    if (status) {
      values.push(status);
      filters.push(`status = $${values.length}`);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const [projects, count, counts] = await Promise.all([
      pool.query<ProjectRow>(
        `SELECT ${PROJECT_FIELDS} FROM app_projects ${where} ORDER BY created_at DESC, id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, limit, offset]
      ),
      pool.query<{ total: string }>(`SELECT COUNT(*) AS total FROM app_projects ${where}`, values),
      pool.query<{ status: string; total: string }>(`SELECT status, COUNT(*) AS total FROM app_projects ${baseWhere} GROUP BY status`, baseValues),
    ]);

    return NextResponse.json({ data: projects.rows, total: Number(count.rows[0]?.total ?? 0), counts: statusCounts(counts.rows), limit, offset });
  } catch {
    console.error('Error fetching projects:');
    return NextResponse.json({ error: 'Failed to fetch projects' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const { title, description, sourceType, sourceId } = body ?? {};
    if (typeof title !== 'string' || !title.trim()) {
      return NextResponse.json({ error: 'title is required' }, { status: 400 });
    }

    const linked = sourceType != null || sourceId != null;
    if (linked && (!['opportunity', 'insight', 'content'].includes(sourceType) ||
        typeof sourceId !== 'string' || !sourceId.trim())) {
      return NextResponse.json({ error: 'Origem inválida.' }, { status: 400 });
    }
    if (description != null && typeof description !== 'string') {
      return NextResponse.json({ error: 'Descrição inválida.' }, { status: 400 });
    }
    const originId = linked ? sourceId.trim() : null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Um arquivado continua acessível pela origem. Se já houver duplicatas,
      // preferimos o mais recente não arquivado sem apagar ou reativar quadros.
      if (linked) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 57))',
          [JSON.stringify([sourceType, originId])]);
        const existing = await client.query<ProjectRow>(
          `SELECT ${PROJECT_FIELDS} FROM app_projects
            WHERE source_type = $1 AND source_id = $2
            ORDER BY (status = 'arquivado') ASC, created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
          [sourceType, originId]
        );
        if (existing.rows.length) {
          await client.query('COMMIT');
          return NextResponse.json({ data: existing.rows[0], existing: true });
        }
      }
      const project = await client.query<ProjectRow>(
        `INSERT INTO app_projects (id, title, description, status, source_type, source_id, created_at)
         VALUES ($1, $2, $3, DEFAULT, $4, $5, NOW())
         RETURNING ${PROJECT_FIELDS}`,
        [crypto.randomUUID(), title.trim(), description ?? null, sourceType ?? null, originId]
      );
      for (const [name, position] of [['Backlog', 1000], ['To Do', 2000], ['Doing', 3000], ['Done', 4000]] as const) {
        await client.query(
          'INSERT INTO app_project_columns (id, project_id, name, position, created_at) VALUES ($1, $2, $3, $4, NOW())',
          [crypto.randomUUID(), project.rows[0].id, name, position]
        );
      }
      await client.query('COMMIT');
      return NextResponse.json({ data: project.rows[0] }, { status: 201 });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch {
    console.error('Falha ao abrir projeto');
    return NextResponse.json({ error: 'Failed to create project' }, { status: 500 });
  }
}
