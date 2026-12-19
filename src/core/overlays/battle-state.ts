import { z } from 'zod';

export const BattleParticipantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  score: z.number().int().min(0).default(0),
});
export type BattleParticipant = z.infer<typeof BattleParticipantSchema>;

export const BattleStateSchema = z.object({
  active: z.boolean().default(false),
  battleId: z.string().nullable().default(null),
  left: BattleParticipantSchema.nullable().default(null),
  right: BattleParticipantSchema.nullable().default(null),
  remainingSeconds: z.number().int().min(0).default(0),
  updatedAt: z.string().nullable().default(null),
});
export type BattleState = z.infer<typeof BattleStateSchema>;

export function emptyBattleState(): BattleState {
  return BattleStateSchema.parse({});
}

/**
 * Computes left/right progress percentages (summing to 100) for a Battle/Match bar.
 * Zero-overhead pure helper; when both scores are 0 returns a balanced 50/50 split.
 */
export function computeBattleSplit(state: BattleState): { leftPct: number; rightPct: number } {
  const left = Math.max(0, state.left?.score ?? 0);
  const right = Math.max(0, state.right?.score ?? 0);
  const total = left + right;
  if (total === 0) return { leftPct: 50, rightPct: 50 };
  const leftPct = Math.round((left / total) * 100);
  return { leftPct, rightPct: 100 - leftPct };
}
