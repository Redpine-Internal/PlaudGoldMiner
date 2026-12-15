import { NextRequest, NextResponse } from 'next/server';
import { driveAccessToken } from '@/lib/auth/config';
import { listDriveFiles } from '@/lib/drive/client';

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
    const pageSize = parseInt(searchParams.get('pageSize') || '20', 10);
    const pageToken = searchParams.get('pageToken') || undefined;
    const folderId = searchParams.get('folderId') || undefined;

    const result = await listDriveFiles(token, {
      pageSize,
      pageToken,
      folderId,
    });

    return NextResponse.json(result);
  } catch {
    console.error('Error listing Drive files');
    return NextResponse.json(
      { error: 'Failed to list Drive files' },
      { status: 500 }
    );
  }
}
