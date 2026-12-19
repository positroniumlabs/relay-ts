import { describe, expect, it } from 'vitest';
import { computeBattleSplit, emptyBattleState } from '../src/core/overlays/battle-state.js';

describe('TikTok Battle/Match overlay state (#119)', () => {
  it('returns an inactive default state with balanced 50/50 split', () => {
    const state = emptyBattleState();
    expect(state.active).toBe(false);
    expect(computeBattleSplit(state)).toEqual({ leftPct: 50, rightPct: 50 });
  });

  it('computes rounded percentages summing to 100', () => {
    const split = computeBattleSplit({
      active: true,
      battleId: 'b-1',
      left: { id: 'a', name: 'Alice', score: 750 },
      right: { id: 'b', name: 'Bob', score: 250 },
      remainingSeconds: 120,
      updatedAt: new Date().toISOString(),
    });
    expect(split).toEqual({ leftPct: 75, rightPct: 25 });
  });
});
