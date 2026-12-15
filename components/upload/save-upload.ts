export async function saveUpload(
  id: string, fields: string, lastSaved: string | null, eligible: boolean,
  saved: (fields: string) => void, send = fetch
) {
  if (fields !== lastSaved) {
    const response = await send(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: fields,
    });
    if (!response.ok || response.redirected) throw new Error('Não foi possível salvar os dados da conversa.');
    saved(fields);
  }
  if (!eligible) return;
  try {
    const response = await send('/api/process', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: id }),
    });
    if (!response.ok || response.redirected) throw new Error('Falha na análise');
  } catch {
    throw new Error('Conversa salva. Tente novamente a análise ou retome pelo acervo.');
  }
}
