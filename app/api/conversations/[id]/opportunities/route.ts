import { qualificationEnabled, qualificationSql } from '@/lib/qualification/query';
import { conversationIdentity } from '@/lib/conversations/identity';
import { NextRequest, NextResponse } from 'next/server';
import { db, pool } from '@/lib/db';
import { conversations, opportunities } from '@/lib/db/schema';
import { eq, or, sql } from 'drizzle-orm';
import { isMiningEligibleConversationType } from '@/lib/conversations/classification';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: reference } = await params;

    const [conversation, duplicate] = await db
      .select({ id: conversations.id, type: conversations.type })
      .from(conversations)
      .where(conversationIdentity(reference, request.nextUrl.searchParams.get('source') === 'plaud'))
      .limit(2);
    if (duplicate) {
      return NextResponse.json({ error: 'Link ambíguo. Abra a conversa pelo acervo.' }, { status: 409 });
    }
    if (!conversation || !isMiningEligibleConversationType(conversation.type)) {
      return NextResponse.json({ data: [] });
    }

    const id = conversation.id;
    const result = await db
      .select()
      .from(opportunities)
      .where(or(
        eq(opportunities.conversationId, id),
        sql`EXISTS (SELECT 1 FROM app_opportunity_sources s WHERE s.opportunity_id::text = ${opportunities.id}::text AND s.conversation_id::text = ${id}::text)`,
      ));

    if (!qualificationEnabled() || !result.length) return NextResponse.json({ data: result });
    const { rows } = await pool.query(
      `SELECT o.id, ${qualificationSql()} AS qualification FROM app_opportunities o WHERE o.id=ANY($1::text[])`,
      [result.map(item => item.id)]
    );
    const qualifications = new Map(rows.map(row => [row.id, row.qualification]));
    return NextResponse.json({ data: result.map(item => ({ ...item, qualification: qualifications.get(item.id) ?? null })) });
  } catch {
    console.error('[API] Falha ao consultar negócios da conversa.');
    return NextResponse.json(
      { error: 'Failed to fetch opportunities' },
      { status: 500 }
    );
  }
}
