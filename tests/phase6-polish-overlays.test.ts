import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '../src/core/config/schema.js';
import { ChatOverlayEngine } from '../src/core/overlays/chat-engine.js';
import { resolveTheme } from '../src/web/src/utils/theme.js';

const logger = pino({ level: 'silent' });

describe('Theme auto mode (#27)', () => {
  it('resolves auto preference from system color scheme and respects explicit overrides', () => {
    expect(resolveTheme('auto', true)).toBe('light');
    expect(resolveTheme('auto', false)).toBe('dark');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('light', false)).toBe('light');
  });
});

describe('In-chat earnings card (#42)', () => {
  it('renders earnings card in ChatOverlayEngine preview when enabled', () => {
    const settings = SettingsSchema.parse({
      overlays: {
        chat: {
          enabled: true,
          show_earnings_card: true,
          earnings_card_interval_seconds: 60,
        },
      },
      earnings: {
        goal_amount: 300,
        goal_label: 'Tagesziel',
      },
    });
    const engine = new ChatOverlayEngine({
      settings,
      overlays: settings.overlays,
      logger,
    });
    engine.setEarningsCard({
      periodLabel: 'Heute',
      currency: 'EUR',
      net: 150,
      gross: 300,
      coins: 30000,
      goalAmount: 300,
      goalLabel: 'Tagesziel',
    });
    const png = engine.previewPng(true);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    // Also renders when there are zero chat messages and overlay_enabled is false.
    const noMsgPng = engine.previewPng(false);
    expect(noMsgPng.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    engine.stop();
  });
});
