import { expect, it } from 'vitest';
import { chatBudget, RESPONSE_TOKENS } from '@/lib/clone/chat-budget';
import { estimateTokens } from '@/lib/ai/client';

it('limita histórico, sistema, contexto e resposta em conjunto', () => {
  const system = 'a'.repeat(800);
  const messages = Array.from({ length: 160 }, (_, i) => ({ role: 'user' as const, text: String(i).repeat(900) }));
  const budget = chatBudget(system, messages);
  expect(budget.retained.at(-1)).toEqual(messages.at(-1));
  expect(budget.retained.length).toBeLessThan(messages.length);
  expect(budget.retained.reduce((sum,m) => sum + estimateTokens(m.text) + 12,
    estimateTokens(system) + RESPONSE_TOKENS + budget.contextTokens)).toBeLessThanOrEqual(9600);
  expect(chatBudget(system, [{ role: 'user', text: 'a'.repeat(27000) }]).retained).toHaveLength(0);
});
