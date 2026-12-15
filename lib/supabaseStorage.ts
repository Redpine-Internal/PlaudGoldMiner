import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Client de Storage ISOLADO do projeto SISTEMA. NUNCA usar as chaves *_EMBEDINGS.
// Só deve ser importado em código de servidor (rotas de API).
const BUCKET = 'idea-enrichment';

let cached: SupabaseClient | null = null;

function client(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.SUPABASE_URL_SISTEMA;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY_SISTEMA;
  if (!url || !key) {
    throw new Error('SUPABASE_URL_SISTEMA / SUPABASE_SERVICE_ROLE_KEY_SISTEMA ausentes');
  }
  cached = createClient(url, key, { auth: { persistSession: false } });
  return cached;
}

/** Os objetos nunca ficam acessíveis por URL pública, mesmo em caso de erro de configuração. */
export async function uploadImage(path: string, file: File) {
  const storage = client().storage;
  const bucket = await storage.getBucket(BUCKET);
  if (bucket.error || bucket.data?.public !== false) throw new Error('O bucket de imagens precisa ser privado.');
  const { error } = await storage.from(BUCKET).upload(path, await file.arrayBuffer(),
    { contentType: file.type, upsert: false, cacheControl: '0' });
  if (error) throw new Error('Falha ao enviar imagem.');
}

export async function signedImage(path: string) {
  const { data, error } = await client().storage.from(BUCKET).createSignedUrl(path, 60);
  if (error || !data?.signedUrl) throw new Error('Imagem indisponível.');
  return data.signedUrl;
}

export async function removeObject(path: string) {
  const { error } = await client().storage.from(BUCKET).remove([path]);
  if (error) throw new Error('Falha ao remover imagem.');
}
