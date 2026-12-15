import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requestOrigin } from '@/lib/auth/request-origin';

// Encerra a sessão do Supabase (limpa cookies) e volta para /login.
export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut();
    if (error) {
      return NextResponse.json({ error: 'Não foi possível encerrar sua sessão. Tente novamente.' }, { status: 502 });
    }

    const response = NextResponse.redirect(new URL('/login', requestOrigin(request)), { status: 303 });
    for (const { name } of request.cookies.getAll()) {
      if (/^(?:__Secure-)?(?:authjs|next-auth)\.session-token(?:\.\d+)?$/.test(name)) {
        response.cookies.set(name, '', { path: '/', secure: name.startsWith('__Secure-'), httpOnly: true, maxAge: 0 });
      }
    }
    return response;
  } catch {
    return NextResponse.json({ error: 'Não foi possível encerrar sua sessão. Tente novamente.' }, { status: 500 });
  }
}
