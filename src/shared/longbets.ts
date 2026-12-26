import { z } from 'zod';
import { MAX_CHATBOT_BET } from './chatbot-points.js';

const amount = z.number().int().min(1).max(MAX_CHATBOT_BET);
export const longBetSettings = z
  .object({
    enabled: z.boolean().default(false),
    max_active: z.number().int().min(1).max(20).default(5),
    output_mode: z.enum(['inherit', 'overlay', 'chat', 'both']).default('inherit'),
    min: amount.default(1),
    max: amount.default(10000),
  })
  .refine((v) => v.min <= v.max, 'Minimum über Maximum');

const id = z.number().int().positive();
export const longBetAction = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    question: z.string().trim().min(1).max(100),
    options: z.array(z.string().trim().min(1).max(30)).min(2).max(6),
    closes_at: z.number().int().positive().max(8640000000000000).optional(),
    min: amount,
    max: amount,
  }),
  z.object({ action: z.literal('lock'), id }),
  z.object({ action: z.literal('cancel'), id }),
  z.object({ action: z.literal('resolve'), id, option: id }),
]);
export type LongBetAction = z.infer<typeof longBetAction>;
export interface LongBet {
  id: number;
  question: string;
  options: string[];
  min: number;
  max: number;
  closes_at?: number;
  status: 'open' | 'locked' | 'resolved' | 'cancelled';
  winner?: number;
  refunded?: boolean;
  totals: number[];
  pool: number;
  participants: number;
}
