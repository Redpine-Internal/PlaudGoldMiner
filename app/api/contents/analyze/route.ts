import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { conversations, opportunities, opportunitySources, contents, contentSources } from '@/lib/db/schema';
import { and, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { generateContentSuggestions } from '@/lib/ai/services/content-suggestion-generator';
import { lockConversations, MiningConflict } from '@/lib/ai/mining-run';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { MINING_ELIGIBLE_CONVERSATION_TYPES } from '@/lib/conversations/classification';

/**
 * Generate content-piece suggestions from recurring themes across processed
 * conversations, persisting them into `contents` (+ `content_sources` for
 * traceability).
 */
export async function POST(request: NextRequest) {
  try {
    const bodySchema = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    });
    const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Parâmetros inválidos: use from/to como YYYY-MM-DD' }, { status: 400 });
    }
    const { from, to } = parsed.data;
    const filters: SQL[] = [
      eq(conversations.status, 'processado'),
      inArray(conversations.type, MINING_ELIGIBLE_CONVERSATION_TYPES),
    ];
    if (from) filters.push(gte(conversations.date, new Date(`${from}T00:00:00Z`)));
    if (to) filters.push(lte(conversations.date, new Date(`${to}T23:59:59Z`)));

    const processed = await db
      .select({ id: conversations.id, title: conversations.title, type: conversations.type,
        summary: conversations.summary, topics: conversations.topics, eligible: sql<number>`count(*) OVER ()::int` })
      .from(conversations)
      .where(and(...filters))
      .orderBy(desc(conversations.date), conversations.id)
      .limit(20);

    if (processed.length < 2) {
      return NextResponse.json(
        { error: 'São necessárias ao menos 2 conversas processadas para sugerir conteúdos.' },
        { status: 400 }
      );
    }

    const ids = processed.map(c => c.id);
    const links = await db.select({
      id: opportunities.id, title: opportunities.title, pain: opportunities.pain, score: opportunities.score,
      primary: opportunities.conversationId, secondary: opportunitySources.conversationId,
    }).from(opportunities)
      .leftJoin(opportunitySources, eq(opportunitySources.opportunityId, opportunities.id))
      .where(or(inArray(opportunities.conversationId, ids), inArray(opportunitySources.conversationId, ids)));
    const enriched = processed.map(conv => {
      const opps = [...new Map(links.filter(l => l.primary === conv.id || l.secondary === conv.id)
        .map(l => [l.id, l])).values()];
      let topics: string[] = [];
      try {
        const value: unknown = JSON.parse(conv.topics || '[]');
        if (Array.isArray(value)) topics = value.filter(t => typeof t === 'string');
      } catch { /* Tópicos legados podem estar em texto livre. */ }
      return {
        id: conv.id, title: conv.title, summary: conv.summary, topics,
        opportunities: opps.map(o => ({ title: o.title, pain: o.pain })),
        problems: opps.filter(o => o.pain).map(o => ({
          description: o.pain, severity: o.score >= 70 ? 'alta' : 'media',
        })),
      };
    });

    const result = await generateContentSuggestions(enriched);

    if (!result.success) {
      const rateLimited = result.error.code === 'RATE_LIMIT';
      return NextResponse.json(
        { error: result.error.message, code: result.error.code },
        { status: rateLimited ? 429 : 500 }
      );
    }

    const saved = await db.transaction(async tx => {
      const current = await lockConversations(tx, ids);
      if (current.some(row => {
        const input = processed.find(c => c.id === row.id);
        return row.status !== 'processado' || !input || input.type !== row.type ||
          input.title !== row.title || input.summary !== row.summary || input.topics !== row.topics;
      })) throw new MiningConflict('As conversas mudaram. Repita a geração de pautas.');

      const rows = [];
      for (const suggestion of result.data.suggestions) {
        const sources = new Map<string, string>();
        for (const ref of suggestion.sourceExcerpts) {
          const id = ref.conversationId.trim().toLowerCase();
          if (ids.includes(id) && ref.excerpt.trim() && !sources.has(id)) sources.set(id, ref.excerpt.trim());
        }
        if (!sources.size) continue;
        const contentId = randomUUID();
        const [created] = await tx.insert(contents).values({
          id: contentId, title: suggestion.title, platform: suggestion.platform,
          subtype: suggestion.subtype?.trim() || null, theme: suggestion.theme,
          outline: JSON.stringify({ angle: suggestion.angle, points: suggestion.outline }),
          mentionCount: sources.size, relevanceScore: suggestion.relevanceScore, relevanceScale: 100,
          status: 'sugerido',
        }).returning();
        const linked = await tx.insert(contentSources).values([...sources].map(([conversationId, excerpt]) =>
          ({ id: randomUUID(), contentId, conversationId, excerpt }))).returning({ id: contentSources.id });
        if (linked.length !== sources.size) throw new Error('Referências incompletas');
        rows.push(created);
      }
      return rows;
    });

    return NextResponse.json({
      data: saved,
      summary: {
        suggestions: saved.length,
        rejected: result.data.suggestions.length - saved.length,
        conversationsAnalyzed: enriched.length, eligible: processed[0].eligible,
      },
    });
  } catch (error) {
    if (error instanceof MiningConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    console.error('[contents] Falha na geração de pautas');
    return NextResponse.json({ error: 'Failed to generate content suggestions' }, { status: 500 });
  }
}
