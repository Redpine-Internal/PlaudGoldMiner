import * as crypto from 'crypto';
import { NextResponse } from 'next/server';
import { generateProjectTasks } from '@/lib/ai/services/project-action-generator';
import type { ProjectAction, ProjectContext } from '@/lib/ai/prompts/project-actions';
import { pool } from '@/lib/db';

const actions: ProjectAction[] = ['aprofundar', 'plano', 'riscos', 'conteudo'];

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let body: { action?: unknown };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido' }, { status: 400 });
  }

  if (!body || typeof body.action !== 'string' || !actions.includes(body.action as ProjectAction)) {
    return NextResponse.json(
      { error: 'Ação inválida. Use aprofundar, plano, riscos ou conteúdo.' },
      { status: 400 }
    );
  }

  try {
    const projectResult = await pool.query(
      'SELECT id, title, description, source_type, status FROM app_projects WHERE id=$1',
      [id]
    );
    const project = projectResult.rows[0] as {
      id: string;
      title: string;
      description: string | null;
      source_type: string | null;
      status: string;
    } | undefined;

    if (!project) {
      return NextResponse.json({ error: 'Projeto não encontrado' }, { status: 404 });
    }

    if (project.status === 'arquivado') {
      return NextResponse.json({ error: 'Retome o projeto antes de gerar tarefas.' }, { status: 409 });
    }
    const action = body.action as ProjectAction;
    const key = crypto.createHash('sha256').update(JSON.stringify([
      id, action, project.title, project.description, project.source_type,
    ])).digest('hex');
    const receipt = `SELECT task_ids FROM app_project_generations WHERE project_id=$1 AND run_key=$2`;
    const existing = await pool.query(receipt, [id, key]);
    if (existing.rows.length) return NextResponse.json({ data: [], existing: true });

    const backlogResult = await pool.query(
      'SELECT id FROM app_project_columns WHERE project_id=$1 ORDER BY position ASC, id LIMIT 1',
      [id]
    );
    const backlogId = backlogResult.rows[0]?.id as string | undefined;

    if (!backlogId) {
      return NextResponse.json({ error: 'Projeto sem colunas' }, { status: 400 });
    }

    const context: ProjectContext = {
      title: project.title,
      description: project.description,
      sourceType: project.source_type,
      extra: null,
    };
    const result = await generateProjectTasks(action, context);

    if (!result.success) {
      return NextResponse.json({ error: result.error.message }, { status: 502 });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Nenhuma conexão fica reservada durante a chamada à IA. A publicação
      // confere a revisão e o recibo sob o mesmo lock do projeto.
      const current = await client.query(
        `SELECT id FROM app_projects WHERE id=$1 AND status <> 'arquivado' AND title=$2
          AND description IS NOT DISTINCT FROM $3 AND source_type IS NOT DISTINCT FROM $4 FOR UPDATE`,
        [id, project.title, project.description, project.source_type]
      );
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'O projeto mudou. Atualize antes de gerar tarefas.' }, { status: 409 });
      }
      if ((await client.query(receipt, [id, key])).rows.length) {
        await client.query('COMMIT');
        return NextResponse.json({ data: [], existing: true });
      }
      const column = await client.query(
        'SELECT id FROM app_project_columns WHERE project_id=$1 ORDER BY position ASC, id LIMIT 1 FOR UPDATE', [id]);
      if (column.rows[0]?.id !== backlogId) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'As colunas mudaram. Atualize o projeto.' }, { status: 409 });
      }
      const positionResult = await client.query(
        'SELECT COALESCE(MAX(position), 0) AS position FROM app_project_tasks WHERE column_id=$1',
        [backlogId]
      );
      let position = Number(positionResult.rows[0].position);
      const tasks = [];

      for (const task of result.data.tasks) {
        position += 1000;
        const inserted = await client.query(
          `INSERT INTO app_project_tasks
             (id, project_id, column_id, title, detail, kind, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, project_id AS "projectId", column_id AS "columnId", title, detail,
                     kind, position, created_at AS "createdAt"`,
          [crypto.randomUUID(), id, backlogId, task.title, task.detail, `ai:${action}`, position]
        );
        tasks.push({ ...inserted.rows[0], projectId: id });
      }

      await client.query(
        'INSERT INTO app_project_generations (run_key,project_id,task_ids) VALUES ($1,$2,$3)',
        [key, id, tasks.map(task => task.id)]
      );
      await client.query('COMMIT');
      return NextResponse.json({ data: tasks }, { status: 201 });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch {
    console.error('Falha ao gerar tarefas do projeto');
    return NextResponse.json({ error: 'Falha ao gerar tarefas do projeto' }, { status: 500 });
  }
}
