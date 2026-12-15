export function driveConfigured(env = process.env) {
  return Boolean(env.AUTH_SECRET?.trim() && env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}

export function driveSession(token: {
  ownerId?: string; accessToken?: string; error?: string; expiresAt?: number;
}, ownerId: string | undefined, server: boolean) {
  const driveConnected = Boolean(ownerId && ownerId === token.ownerId && !token.error &&
    token.accessToken && token.expiresAt && token.expiresAt * 1000 > Date.now());
  return {
    driveConnected,
    driveConfigured: driveConfigured(),
    ...(server && driveConnected ? { accessToken: token.accessToken } : {}),
  };
}
