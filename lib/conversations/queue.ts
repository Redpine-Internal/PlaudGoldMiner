import { miningEligibleSql } from '@/lib/conversations/classification';

export const hasTranscript = "COALESCE(c.transcription, '') ~ '[^[:space:]]'";
export const conversationQueues = {
  processar: `c.status = 'pendente' AND ${hasTranscript} AND ${miningEligibleSql('c.type')}`,
  transcricao: `c.source = 'plaud' AND NOT (${hasTranscript})`,
};
