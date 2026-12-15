import { NextRequest, NextResponse } from 'next/server';
import { driveAccessToken } from '@/lib/auth/config';
import { listDriveFolders } from '@/lib/drive/client';

export async function GET(request: NextRequest) {
  try {
    const token = await driveAccessToken();
    if (token === null) return NextResponse.json({ error: 'Google Drive não configurado.' }, { status: 503 });

    if (!token) {
      return NextResponse.json(
        { error: 'Not authenticated with Google' },
        { status: 401 }
      );
    }

    const searchParams = request.nextUrl.searchParams;
    const pageSize = parseInt(searchParams.get('pageSize') || '50', 10);
    const pageToken = searchParams.get('pageToken') || undefined;
    const parentId = searchParams.get('parentId') || undefined;

    const result = await listDriveFolders(token, {
      pageSize,
      pageToken,
      parentId,
    });

    return NextResponse.json(result);
  } catch {
    console.error('Error listing Drive folders');
    return NextResponse.json(
      { error: 'Failed to list Drive folders' },
      { status: 500 }
    );
  }
}
