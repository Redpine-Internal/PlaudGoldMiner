import { listFiles, type PlaudFile } from '@/lib/plaud/client';
import { normalizePlaudFileId } from '@/lib/plaud/ingest';

/** Um único recorte e uma única regra de identidade para sincronização e status. */
export async function listInventory(maxPages?: number) {
  const files = new Map<string, PlaudFile>();
  let size = 50;
  for (let page = 1; !maxPages || page <= maxPages; page++) {
    const result = await listFiles(page, size);
    const effective = result.page_size ?? size;
    if ((result.page != null && result.page !== page) ||
        !Number.isInteger(effective) || effective <= 0 || (page > 1 && effective !== size)) {
      throw new Error('Paginação inconsistente no Plaud. Confira o acervo antes de sincronizar.');
    }
    size = effective;
    const before = files.size;
    for (const file of result.data) {
      const key = normalizePlaudFileId(file.id);
      if (!key) throw new Error('Gravação do Plaud sem identificador.');
      if (!files.has(key) || file.id.startsWith('of_')) files.set(key, file);
    }
    if (result.data.length < size) break;
    if (files.size === before) throw new Error('O Plaud repetiu uma página inteira do acervo.');
  }
  return files;
}
