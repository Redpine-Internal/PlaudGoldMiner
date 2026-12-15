import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { conversations, opportunities, contents } from '@/lib/db/schema';
import { desc, and, sql, count, getTableColumns } from 'drizzle-orm';
import { z } from 'zod';
import { contentIsEligibleSql, opportunityHasEligibleSourceSql, miningEligibleSql } from '@/lib/conversations/classification';

interface ExportRequest {
  includeConversations: boolean;
  includeOpportunities: boolean;
  includeContents: boolean;
  includeSummaries: boolean;
  includeTranscriptions: boolean;
  dateBasis?: 'conversation' | 'artifact' | 'legacy';
  startDate?: string;
  endDate?: string;
}

const range = z.object({
  dateBasis: z.enum(['legacy','conversation','artifact']).default('legacy'),
  startDate: z.iso.date().optional(), endDate: z.iso.date().optional(),
}).refine(input => !input.startDate || !input.endDate || input.startDate <= input.endDate);

function filters(input: z.infer<typeof range>) {
  const { startDate, endDate, dateBasis } = input;
  const interval = (day: ReturnType<typeof sql.raw>) => and(
    startDate ? sql`${day} >= ${startDate}::date` : undefined,
    endDate ? sql`${day} <= ${endDate}::date` : undefined,
  );
  const forSection = (section: 'app_contents' | 'app_opportunities') => {
    const eligible = sql.raw(section === 'app_contents'
      ? contentIsEligibleSql(section) : opportunityHasEligibleSourceSql(section));
    if (dateBasis === 'legacy' || (!startDate && !endDate)) return eligible;
    if (dateBasis === 'artifact') return and(eligible, interval(sql.raw(`(${section}.created_at AT TIME ZONE 'UTC')::date`)));
    const link = section === 'app_contents'
      ? sql`EXISTS (SELECT 1 FROM app_content_sources s WHERE s.content_id=app_contents.id AND s.conversation_id=c.id)`
      : sql`(app_opportunities.conversation_id=c.id OR EXISTS (SELECT 1 FROM app_opportunity_sources s
           WHERE s.opportunity_id=app_opportunities.id AND s.conversation_id=c.id::text))`;
    return sql`EXISTS (SELECT 1 FROM conversations c WHERE ${link}
      AND ${sql.raw(miningEligibleSql('c.type'))} AND ${interval(sql.raw('c.date'))})`;
  };
  return {
    conversation: interval(sql.raw('conversations.date')),
    opportunity: forSection('app_opportunities'), content: forSection('app_contents'),
  };
}

export async function POST(request: NextRequest) {
  try {
    const body: ExportRequest = await request.json();

    const {
      includeConversations,
      includeOpportunities,
      includeContents,
      includeSummaries,
      includeTranscriptions,

    } = body;

    const exportData: Record<string, unknown> = {
      exportedAt: new Date().toISOString(),
      version: '1.0',
    };

    const parsed = range.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'Recorte de datas inválido.' }, { status: 400 });
    const filter = filters(parsed.data);
    exportData.dateBasis = parsed.data.dateBasis;
    exportData.artifactTimeZone = 'UTC';

    // Export conversations
    if (includeConversations) {
      const convResult = await db
        .select()
        .from(conversations)
        .where(filter.conversation)
        .orderBy(desc(conversations.date));

      exportData.conversations = convResult.map((c) => ({
        id: c.id,
        title: c.title,
        date: c.date,
        duration: c.duration,
        type: c.type,
        status: c.status,
        source: c.source,
        participants: c.participants ? JSON.parse(c.participants) : [],
        topics: c.topics ? JSON.parse(c.topics) : [],
        tags: c.tags ? JSON.parse(c.tags) : [],
        ...(includeSummaries && { summary: c.summary }),
        ...(includeTranscriptions && { transcription: c.transcription }),
      }));
    }

    // Export opportunities
    if (includeOpportunities) {
      const oppResult = await db
        .select()
        .from(opportunities)
        .where(filter.opportunity)
        .orderBy(desc(opportunities.createdAt));

      exportData.opportunities = oppResult.map((o) => ({
        id: o.id,
        conversationId: o.conversationId,
        title: o.title,
        pain: o.pain,
        context: o.context,
        score: o.score,
        type: o.type,
        status: o.status,
        notes: o.notes,
        tags: o.tags ? JSON.parse(o.tags) : [],
      }));
    }

    // Export content suggestions
    if (includeContents) {
      const contentResult = await db
        .select({
          ...getTableColumns(contents),
          verifiedCount: sql<number>`(SELECT count(DISTINCT s.conversation_id)::int FROM app_content_sources s
            JOIN conversations c ON c.id=s.conversation_id WHERE s.content_id=app_contents.id
            AND s.excerpt ~ '[^[:space:]]' AND ${sql.raw(miningEligibleSql('c.type'))})`,
        })
        .from(contents)
        .where(filter.content)
        .orderBy(desc(contents.createdAt));

      exportData.contents = contentResult.map((c) => ({
        id: c.id,
        title: c.title,
        platform: c.platform,
        theme: c.theme,
        outline: c.outline,
        mentionCount: c.verifiedCount,
        relevanceScore: c.relevanceScore,
        relevanceScale: c.relevanceScale,
        status: c.status,
        notes: c.notes,
      }));
    }

    exportData.counts = Object.fromEntries(Object.entries(exportData)
      .filter(([, rows]) => Array.isArray(rows)).map(([name, rows]) => [name, (rows as unknown[]).length]));
    return NextResponse.json(exportData);
  } catch {
    console.error('[export] Falha na exportação');
    return NextResponse.json(
      { error: 'Failed to export data' },
      { status: 500 }
    );
  }
}

// GET endpoint to fetch counts for preview
export async function GET(request: NextRequest) {
  try {
    const parsed = range.safeParse(Object.fromEntries(request.nextUrl.searchParams));
    if (!parsed.success) return NextResponse.json({ error: 'Recorte de datas inválido.' }, { status: 400 });
    const filter = filters(parsed.data);
    const [[conv], [opp], [content]] = await Promise.all([
      db.select({ total: count() }).from(conversations).where(filter.conversation),
      db.select({ total: count() }).from(opportunities).where(filter.opportunity),
      db.select({ total: count() }).from(contents).where(filter.content),
    ]);
    return NextResponse.json({
      dateBasis: parsed.data.dateBasis, artifactTimeZone: 'UTC',
      counts: { conversations: conv.total, opportunities: opp.total, contents: content.total },
    });
  } catch {
    return NextResponse.json({ error: 'Não foi possível obter as contagens.' }, { status: 500 });
  }
}
