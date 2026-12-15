import NextAuth, { type DefaultSession } from 'next-auth';
import { driveConfigured, driveSession } from '@/lib/auth/drive-session';
import { createClient } from '@/lib/supabase/server';
import { isAllowedUserEmail } from '@/lib/auth/access';
import Google from 'next-auth/providers/google';

declare module 'next-auth' {
  interface Session extends DefaultSession {
    driveConnected?: boolean;
    driveConfigured?: boolean;
    error?: string;
  }
}

// Extended JWT type for token callback
interface ExtendedJWT {
  ownerId?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  error?: string;
}

async function currentOperator() {
  const { data: { user } } = await (await createClient()).auth.getUser();
  return user && isAllowedUserEmail(user.email) ? user.id : undefined;
}

function configureDrive(server: boolean) {
  return NextAuth({
  // Em produção o Auth.js exige host confiável; atrás do proxy do Cloud Run
  // (e no container local) o Host recebido não é o da URL pública, então sem
  // isto toda rota /api/auth/* responde 500 (UntrustedHost).
  trustHost: true,
  providers: driveConfigured() ? [
    Google({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      authorization: {
        params: {
          scope: 'openid email profile https://www.googleapis.com/auth/drive.readonly',
          access_type: 'offline',
          prompt: 'consent',
        },
      },
    }),
  ] : [],
  callbacks: {
    async jwt({ token, account }) {
      const extToken = token as ExtendedJWT & typeof token;

      const ownerId = await currentOperator();
      if (!ownerId || (!account && extToken.ownerId !== ownerId)) return null;
      // A autorização OAuth pertence apenas ao operador que a concluiu.
      if (account) {
        return {
          ...extToken,
          ownerId,
          accessToken: account.access_token,
          refreshToken: account.refresh_token,
          expiresAt: account.expires_at,
        };
      }

      // Token hasn't expired yet
      if (extToken.expiresAt && Date.now() < extToken.expiresAt * 1000) {
        return extToken;
      }

      // Token has expired, try to refresh
      if (extToken.refreshToken) {
        try {
          const response = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: process.env.GOOGLE_CLIENT_ID!,
              client_secret: process.env.GOOGLE_CLIENT_SECRET!,
              grant_type: 'refresh_token',
              refresh_token: extToken.refreshToken,
            }),
          });

          const tokens = await response.json();

          if (!response.ok) throw tokens;

          return {
            ...extToken,
            error: undefined,
            accessToken: tokens.access_token,
            expiresAt: Math.floor(Date.now() / 1000 + tokens.expires_in),
            refreshToken: tokens.refresh_token ?? extToken.refreshToken,
          };
        } catch {
          console.error('[Drive] Falha ao renovar a autorização');
          return { ...extToken, error: 'RefreshAccessTokenError' };
        }
      }

      return extToken;
    },
    async session({ session, token }) {
      const extToken = token as ExtendedJWT & typeof token;
      return { expires: session.expires, ...driveSession(extToken, extToken.ownerId, server) };
    },
  },
  });
}

// A sessão que chega ao navegador contém somente sinalizadores e expiração.
export const { handlers } = configureDrive(false);
const serverAuth = configureDrive(true).auth;
export async function driveAccessToken() {
  if (!driveConfigured()) return null;
  const session = await serverAuth() as { accessToken?: string } | null;
  return session?.accessToken;
}
