import { z } from 'zod';

export const messageBody = z.object({
  message: z.string().trim().min(1).max(2000),
  conversation_id: z.string().uuid().nullable().optional(),
  locale: z.enum(['ar', 'en']),
}).strict();
