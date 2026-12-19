import {
  BattleStateSchema,
  computeBattleSplit,
  emptyBattleState,
  type BattleParticipant,
  type BattleState,
} from './battle-state.js';

export interface BattleUpdateInput {
  battleId?: string | null;
  left?: BattleParticipant | null;
  right?: BattleParticipant | null;
  remainingSeconds?: number;
  active?: boolean;
}

/**
 * Holds live TikTok Battle / Match state (#119) and provides normalized
 * progress percentages and timer formatting for the canvas renderer and API.
 */
export class BattleController {
  private state: BattleState = emptyBattleState();

  getState(): BattleState {
    return {
      ...this.state,
      left: this.state.left ? { ...this.state.left } : null,
      right: this.state.right ? { ...this.state.right } : null,
    };
  }

  update(input: BattleUpdateInput, now: Date = new Date()): BattleState {
    const next = BattleStateSchema.parse({
      active: input.active ?? true,
      battleId: input.battleId === undefined ? this.state.battleId : input.battleId,
      left: input.left === undefined ? this.state.left : input.left,
      right: input.right === undefined ? this.state.right : input.right,
      remainingSeconds: Math.max(
        0,
        Math.round(input.remainingSeconds ?? this.state.remainingSeconds),
      ),
      updatedAt: now.toISOString(),
    });
    this.state = next;
    return this.getState();
  }

  /**
   * Advances the match countdown by `seconds` (default 1 s) while active.
   */
  tick(seconds = 1): BattleState {
    if (!this.state.active || this.state.remainingSeconds <= 0) return this.getState();
    this.state = {
      ...this.state,
      remainingSeconds: Math.max(0, this.state.remainingSeconds - Math.max(0, Math.round(seconds))),
    };
    return this.getState();
  }

  clear(): BattleState {
    this.state = emptyBattleState();
    return this.getState();
  }

  getSplit(): { leftPct: number; rightPct: number } {
    return computeBattleSplit(this.state);
  }
}

export function formatBattleTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
