import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  getBucket: vi.fn(), upload: vi.fn(), sign: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    storage: {
      getBucket: storage.getBucket,
      from: () => ({ upload: storage.upload, createSignedUrl: storage.sign }),
    },
  }),
}));
import { signedImage, uploadImage } from '@/lib/supabaseStorage';

const path = 'enrichment/content/a/id.png';
const image = new File(['imagem'], 'teste.png', { type: 'image/png' });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SUPABASE_URL_SISTEMA', 'https://storage.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY_SISTEMA', 'apenas-teste');
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('Storage de ideias', () => {
  it.each([{ data: { public: true } }, { error: {} }, { data: null }])('não envia ao bucket público ou desconhecido', async result => {
    storage.getBucket.mockResolvedValue(result);
    await expect(uploadImage(path, image)).rejects.toThrow(/privado/);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it('usa o bucket privado sem sobrescrever arquivos e assina cada leitura por um minuto', async () => {
    storage.getBucket.mockResolvedValue({ data: { public: false } });
    storage.upload.mockResolvedValue({ error: null });
    storage.sign.mockResolvedValue({ data: { signedUrl: 'https://storage.invalid/object' } });
    await uploadImage(path, image);
    expect(storage.getBucket).toHaveBeenCalledWith('idea-enrichment');
    expect(storage.upload).toHaveBeenCalledWith(path, expect.any(ArrayBuffer),
      expect.objectContaining({ upsert: false, contentType: 'image/png' }));
    await signedImage(path);
    expect(storage.sign).toHaveBeenCalledWith(path, 60);
  });
});
