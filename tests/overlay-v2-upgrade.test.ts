import { describe, expect, it } from 'vitest';
import {
  upgradeRawSceneToV2,
  upgradeRawSettingsToV2,
} from '../src/core/overlays/overlay-v2-upgrade.js';

describe('upgradeRawSettingsToV2 / upgradeRawSceneToV2 (v0.75.1 WoW migration)', () => {
  it('drops removed wow_hud/wow_model layers, rewrites wow_available, and strips blizzard', () => {
    const res = upgradeRawSettingsToV2({
      blizzard: { enabled: true, client_id: 'abc' },
      overlays: {
        version: 2,
        layers: [
          { id: 'v1', kind: 'video', visible_when: 'always' },
          { id: 'w1', kind: 'wow_hud', visible_when: 'wow_available' },
          { id: 'w2', kind: 'wow_model', visible_when: 'always' },
          { id: 't1', kind: 'text', visible_when: 'wow_available' },
        ],
      },
    });

    expect(res.changed).toBe(true);
    expect('blizzard' in res.settings).toBe(false);
    const layers = (res.settings.overlays as { layers: Array<Record<string, unknown>> }).layers;
    expect(layers).toHaveLength(2);
    expect(layers[0]?.id).toBe('v1');
    expect(layers[1]?.id).toBe('t1');
    expect(layers[1]?.visible_when).toBe('always');
  });

  it('applies the same WoW cleanup to saved scenes', () => {
    const res = upgradeRawSceneToV2({
      id: 's1',
      blizzard: { enabled: false },
      overlays: {
        version: 2,
        layers: [
          { id: 'v1', kind: 'video', visible_when: 'always' },
          { id: 'w1', kind: 'wow_hud', visible_when: 'wow_available' },
        ],
      },
    });

    expect(res.changed).toBe(true);
    expect('blizzard' in res.scene).toBe(false);
    const layers = (res.scene.overlays as { layers: Array<Record<string, unknown>> }).layers;
    expect(layers).toHaveLength(1);
    expect(layers[0]?.id).toBe('v1');
  });
});

describe('0.81.0 New Year special migration', () => {
  it('keeps ordinary layers, custom commands and templates and is stable on a second pass', () => {
    const raw = {
      chatbot: {
        silvester: { enabled: true },
        command_aliases: { points: 'stand', rakete: 'boom', prost: 'cheers', orakel: 'x', silvestertipp: 'y' },
        command_templates: { points: 'Saldo', silvester_prost_end: 'Ende' },
        community: { commands: [{ name: 'prost', text: 'Hallo' }] },
      },
      overlays: {
        version: 2,
        layers: [
          { id: 'v', kind: 'video', x: 12, silvester_effect: 'mixed' },
          { id: 'fx', kind: 'silvester_effects' },
          { id: 'hud', kind: 'silvester_countdown' },
          { id: 'bar', kind: 'progress_bar', goal_source: 'silvester_raketen' },
          { id: 'normal', kind: 'progress_bar', goal_source: 'viewers' },
          { id: 'title', kind: 'text', text: 'Hallo', goal_source: 'silvester_raketen' },
        ],
      },
    };
    const first = upgradeRawSettingsToV2(raw);
    expect(first.changed).toBe(true);
    expect(first.settings.chatbot).toEqual({
      command_aliases: { points: 'stand' },
      command_templates: { points: 'Saldo' },
      community: raw.chatbot.community,
    });
    expect(first.settings.overlays).toEqual({
      version: 2,
      layers: [
        { id: 'v', kind: 'video', x: 12 },
        { id: 'normal', kind: 'progress_bar', goal_source: 'viewers' },
        { id: 'title', kind: 'text', text: 'Hallo', goal_source: 'manual' },
      ],
    });
    expect(raw.overlays.layers).toHaveLength(6);
    expect(upgradeRawSettingsToV2(first.settings)).toEqual({ settings: first.settings, changed: false });
  });
});
