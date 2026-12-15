import { estimateTokens } from '@/lib/ai/client';

export const RESPONSE_TOKENS = 1200;
const TOTAL_TOKENS = 9600;
type Message = { role: 'clone' | 'user'; text: string };

/** Reserva espaço para resposta e enquadramento de mensagens, sem cortar a última pergunta. */
export function chatBudget(system: string, messages: Message[]) {
  let available = TOTAL_TOKENS - RESPONSE_TOKENS - estimateTokens(system) - 128;
  const retained: Message[] = [];
  for (const msg of [...messages].reverse()) {
    const cost = estimateTokens(msg.text) + 12;
    if (available - cost < 1500) break;
    retained.unshift(msg);
    available -= cost;
  }
  return { retained, contextTokens: Math.min(6000, available) };
}
