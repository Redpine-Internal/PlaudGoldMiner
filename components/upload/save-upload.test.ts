import { expect, it, vi } from 'vitest';
import { conversationUpdateSchema } from '@/lib/validators/conversation';
import { saveUpload } from '@/components/upload/save-upload';

it('após falha só repete a análise, preservando o mesmo ID e os campos salvos', async () => {
  let last: string | null = null;
  const send = vi.fn().mockResolvedValueOnce(Response.json({})).mockRejectedValueOnce(new Error())
    .mockResolvedValue(Response.json({}));
  const save = (body: string) => saveUpload('id', body, last, true, value => { last = value; }, send);
  await expect(save('{"title":"a"}')).rejects.toThrow(/Conversa salva/);
  await save('{"title":"a"}');
  expect(send.mock.calls.map(c => c[1].method)).toEqual(['PATCH','POST','POST']);
  expect(JSON.parse(send.mock.calls[2][1].body)).toEqual({conversationId:'id'});
  await save('{"title":"b"}');
  expect(send.mock.calls[3][1].method).toBe('PATCH');
});
it('não inicia IA para classificação não elegível', async () => {
  const send = vi.fn().mockResolvedValue(Response.json({}));
  await saveUpload('x','{}',null,false,vi.fn(),send);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([null, '', false, 0])('recusa a data inválida %s sem gravar 1970', date => {
  expect(conversationUpdateSchema.safeParse({ date }).success).toBe(false);
});
