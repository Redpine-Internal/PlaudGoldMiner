import { loadPlaudDetail } from '@/lib/plaud/detail';

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  return loadPlaudDetail((await ctx.params).id);
}
