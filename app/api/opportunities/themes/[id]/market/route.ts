import { NextResponse } from 'next/server';
import { z } from 'zod';
import { pool } from '@/lib/db';
import { scanMarket, describeMarket } from '@/lib/ai/services/market-scan';
import { buildQuery, MARKET_TERMS } from '@/lib/business-themes/market';

const requestSchema = z.object({
  term: z.enum(MARKET_TERMS),
  confirmed: z.literal(true),
}).strict();

/** Nenhuma consulta externa é disparada sem confirmar a prévia de um termo público. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Selecione um termo público e confirme a consulta.' }, { status: 400 });
  }
  const { term } = parsed.data;
  try {
    const theme = await pool.query<{ version: string }>(
      `SELECT xmin::text AS version FROM app_business_themes WHERE id = $1 AND status <> 'arquivado'`,
      [id]
    );
    if (!theme.rowCount) {
      return NextResponse.json({ error: 'Tema ativo não encontrado.' }, { status: 404 });
    }

    const res = await scanMarket(term, { signal: request.signal });
    if (!res.success) {
      const status = res.error.code === 'NOT_CONFIGURED' ? 503 : res.error.code === 'RATE_LIMIT' ? 429 : 502;
      const message = res.error.code === 'NO_RESULTS'
        ? 'A busca não retornou fontes verificáveis. A leitura anterior foi mantida.'
        : 'Pesquisa indisponível. A leitura anterior foi mantida.';
      return NextResponse.json({ error: message }, { status });
    }

    const { scan } = res;
    const result = await pool.query(
      `UPDATE app_business_themes
          SET market_saturation = $2, market_confidence = $3, market_big_players = $4,
              market_content_only = $5, market_sources = $6::jsonb,
              market_query = $7, market_scanned_at = now(), updated_at = now()
        WHERE id = $1 AND xmin::text = $8`,
      [id, scan.saturation, scan.confidence, scan.bigPlayers, scan.contentOnly,
        JSON.stringify(scan.sources), buildQuery(term), theme.rows[0].version]
    );
    if (!result.rowCount) {
      return NextResponse.json({ error: 'O tema mudou durante a pesquisa. Atualize o painel.' }, { status: 409 });
    }
    return NextResponse.json({ data: { ...scan, summary: describeMarket(scan) } });
  } catch {
    console.error('[API] Falha ao consultar o mercado');
    return NextResponse.json({ error: 'Falha ao analisar o mercado' }, { status: 500 });
  }
}
