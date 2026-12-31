import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { OverlayLayerSchema } from '../src/core/config/schema.js';
import {
  MultiLayerRenderer,
  resolveGoalMetrics,
  resolveLayerTemplates,
} from '../src/core/overlays/layer-renderer.js';
import {
  formatSilvesterClock,
  resolveSilvesterCountdownData,
  resolveSilvesterTargetMs,
} from '../src/core/overlays/silvester-renderer.js';

describe('Silvester countdown and effects overlay', () => {
  it('resolves next New Year midnight and preserves celebration window right after 00:00', () => {
    const dec31 = new Date(2026, 11, 31, 23, 55, 0, 0).getTime();
    const targetBefore = resolveSilvesterTargetMs(dec31, '', 120);
    expect(targetBefore.targetYear).toBe(2027);
    expect(targetBefore.targetMs - dec31).toBe(5 * 60 * 1000);

    const jan1Early = new Date(2027, 0, 1, 0, 0, 45, 0).getTime();
    const targetDuring = resolveSilvesterTargetMs(jan1Early, '', 120);
    expect(targetDuring.targetYear).toBe(2027);
    expect(jan1Early - targetDuring.targetMs).toBe(45 * 1000);

    const jan1Later = new Date(2027, 0, 1, 0, 5, 0, 0).getTime();
    const targetAfter = resolveSilvesterTargetMs(jan1Later, '', 120);
    expect(targetAfter.targetYear).toBe(2028);
  });

  it('transitions through normal, final_minute, final_ten, and celebration phases', () => {
    const targetIso = '2027-01-01T00:00:00.000Z';
    const targetMs = Date.parse(targetIso);
    const layer = OverlayLayerSchema.parse({
      id: 'ny-counter',
      kind: 'silvester_countdown',
      silvester_target: targetIso,
      silvester_celebration_seconds: 120,
    });

    const atNormal = resolveSilvesterCountdownData(layer, { width: 1280, height: 720, nowMs: targetMs - 180_000 }, '', '');
    expect(atNormal.phase).toBe('normal');
    expect(atNormal.clockText).toBe('00:03:00');

    const atFinalMin = resolveSilvesterCountdownData(layer, { width: 1280, height: 720, nowMs: targetMs - 30_000 }, '', '');
    expect(atFinalMin.phase).toBe('final_minute');

    const atFinalTen = resolveSilvesterCountdownData(layer, { width: 1280, height: 720, nowMs: targetMs - 5_000 }, '', '');
    expect(atFinalTen.phase).toBe('final_ten');

    const atCelebration = resolveSilvesterCountdownData(layer, { width: 1280, height: 720, nowMs: targetMs + 2_000 }, '', '');
    expect(atCelebration.phase).toBe('celebration');
    expect(atCelebration.clockText).toBe('00:00:00');
  });

  it('resolves {{new_year_countdown}} and {{new_year_year}} template tokens', () => {
    const targetIso = '2027-01-01T00:00:00.000Z';
    const targetMs = Date.parse(targetIso);
    const layer = OverlayLayerSchema.parse({
      id: 'ny-text',
      kind: 'text',
      silvester_target: targetIso,
      text: 'Noch {{new_year_countdown}} bis {{new_year_year}}!',
    });
    const rendered = resolveLayerTemplates(layer.text, layer, {
      width: 1280,
      height: 720,
      nowMs: targetMs - 90_000,
    });
    expect(rendered).toBe('Noch 00:01:30 bis 2027!');
    expect(formatSilvesterClock(90_061)).toBe('1T · 01:01:01');
  });

  it('renders silvester_countdown and silvester_effects layers on Skia canvas in studio and live modes', () => {
    const targetIso = '2027-01-01T00:00:00.000Z';
    const targetMs = Date.parse(targetIso);
    const layers = [
      OverlayLayerSchema.parse({
        id: 'ny-fx',
        kind: 'silvester_effects',
        silvester_effect: 'mixed',
        silvester_intensity: 'high',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        z_index: 20,
      }),
      OverlayLayerSchema.parse({
        id: 'ny-cd',
        kind: 'silvester_countdown',
        silvester_target: targetIso,
        x: 34,
        y: 4,
        width: 32,
        height: 12,
        z_index: 30,
      }),
    ];

    const renderer = new MultiLayerRenderer();
    const canvas = createCanvas(640, 360);
    const ctx = canvas.getContext('2d');

    // Studio preview
    const studioStats = renderer.render(ctx, layers, {
      width: 640,
      height: 360,
      nowMs: targetMs - 15_000,
      forceVisibleInStudio: true,
      sample: true,
    });
    expect(studioStats.activeLayers).toBe(2);

    // Live animation across countdown -> midnight celebration with manual burst
    expect(renderer.hasContinuousLayer(layers, { width: 640, height: 360, nowMs: targetMs - 5_000 })).toBe(true);
    expect(renderer.hasTimeSensitiveLayer(layers, { width: 640, height: 360, nowMs: targetMs - 5_000 })).toBe(true);

    const liveStats = renderer.render(ctx, layers, {
      width: 640,
      height: 360,
      nowMs: targetMs + 1_000,
      silvesterBursts: [
        {
          id: 'burst-1',
          kind: 'firework',
          label: '🎆 MaxLive',
          count: 2,
          triggeredAtMs: targetMs + 500,
        },
      ],
    });
    expect(liveStats.activeLayers).toBe(2);
    const pixels = ctx.getImageData(0, 0, 640, 360).data;
    const nonZeroAlpha = pixels.some((val, idx) => idx % 4 === 3 && val > 0);
    expect(nonZeroAlpha).toBe(true);
  });

  it('resolves silvester_raketen barometer goal metrics and template tokens', () => {
    const layer = OverlayLayerSchema.parse({
      id: 'ny-barometer',
      kind: 'progress_bar',
      goal_source: 'silvester_raketen',
      goal_target: 10,
      goal_unit: 'Raketen',
      text: 'Barometer {{silvester_raketen}}/{{silvester_raketen_goal}} {{silvester_gift_rush}}',
    });

    const liveCtx = {
      width: 1280,
      height: 720,
      nowMs: Date.now(),
      silvesterBarometer: { count: 7, goal: 12, giftRushActive: true },
    };
    expect(resolveGoalMetrics(layer, liveCtx)).toEqual({
      value: 7,
      target: 12,
      ratio: 7 / 12,
      percent: 58,
    });
    expect(resolveLayerTemplates(layer.text, layer, liveCtx)).toBe('Barometer 7/12 ⚡ GIFT-RAUSCH!');

    const sampleGoal = resolveGoalMetrics(layer, { width: 1280, height: 720, nowMs: Date.now(), sample: true });
    expect(sampleGoal.value).toBe(6);
    expect(sampleGoal.target).toBe(10);
  });
});
