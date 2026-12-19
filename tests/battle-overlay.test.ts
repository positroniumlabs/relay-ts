import { describe, expect, it } from 'vitest';
import { BattleController, formatBattleTimer } from '../src/core/overlays/battle-controller.js';
import { renderBattleOverlayPng } from '../src/core/overlays/battle-renderer.js';

describe('BattleController & BattleRenderer (#119)', () => {
  it('formats battle countdown timers as MM:SS', () => {
    expect(formatBattleTimer(0)).toBe('00:00');
    expect(formatBattleTimer(5)).toBe('00:05');
    expect(formatBattleTimer(185)).toBe('03:05');
    expect(formatBattleTimer(-10)).toBe('00:00');
  });

  it('tracks live updates, countdown ticks, split, and clear', () => {
    const controller = new BattleController();
    expect(controller.getState().active).toBe(false);
    expect(controller.getSplit()).toEqual({ leftPct: 50, rightPct: 50 });

    controller.update({
      battleId: 'match-42',
      left: { id: 'a', name: 'Alice', score: 300 },
      right: { id: 'b', name: 'Bob', score: 100 },
      remainingSeconds: 90,
    });
    expect(controller.getState().active).toBe(true);
    expect(controller.getSplit()).toEqual({ leftPct: 75, rightPct: 25 });

    controller.tick(30);
    expect(controller.getState().remainingSeconds).toBe(60);

    controller.clear();
    expect(controller.getState().active).toBe(false);
    expect(controller.getState().battleId).toBeNull();
  });

  it('returns null when inactive and renders a valid PNG buffer when active', () => {
    const controller = new BattleController();
    expect(renderBattleOverlayPng(controller.getState())).toBeNull();

    const active = controller.update({
      battleId: 'match-7',
      left: { id: 'a', name: 'Alpha', score: 1200 },
      right: { id: 'b', name: 'Beta', score: 800 },
      remainingSeconds: 125,
    });
    const png = renderBattleOverlayPng(active);
    expect(png).not.toBeNull();
    // PNG magic bytes: 89 50 4E 47
    expect(png!.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });
});
