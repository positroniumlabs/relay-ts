import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, OverlayLayerSchema, type Settings } from '../src/core/config/schema.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import {
  BlizzardService,
  buildForeverCharacterSlug,
  parseForeverMedia,
  resolveBlizzardNamespace,
} from '../src/core/integrations/blizzard/service.js';
import {
  MultiLayerRenderer,
  isLayerVisible,
  resolveLayerTemplates,
  type LayerRenderContext,
} from '../src/core/overlays/layer-renderer.js';

const logger = pino({ level: 'silent' });
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-blizzard-'));
  tempDirs.push(dir);
  return dir;
}

function makeSettings(overrides?: Partial<Settings['blizzard']>): Settings {
  const base = structuredClone(DEFAULT_SETTINGS);
  base.blizzard = {
    ...base.blizzard,
    ...overrides,
  };
  return base;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Blizzard WoW Forever helpers', () => {
  it('builds realmless {name}-{surname} slugs with normalized characters', () => {
    expect(buildForeverCharacterSlug('Theron', 'Sturmsang')).toBe('theron-sturmsang');
    expect(buildForeverCharacterSlug('  Jörg ', ' Löwenherz ')).toBe('jorg-lowenherz');
    expect(buildForeverCharacterSlug('OnlyFirst', '')).toBe('onlyfirst');
    expect(buildForeverCharacterSlug('', 'Surname')).toBe('');
  });

  it('resolves profile-forever-{region} by default or uses custom namespace', () => {
    expect(resolveBlizzardNamespace('eu', '')).toBe('profile-forever-eu');
    expect(resolveBlizzardNamespace('us', '   ')).toBe('profile-forever-us');
    expect(resolveBlizzardNamespace('eu', 'profile-classic-eu')).toBe('profile-classic-eu');
  });

  it('prefers transparent main-raw over main regardless of asset array ordering', () => {
    const parsed = parseForeverMedia({
      assets: [
        { key: 'main', value: 'https://render.example/with-bg.jpg' },
        { key: 'main-raw', value: 'https://render.example/transparent.png' },
        { key: 'inset', value: 'https://render.example/inset.jpg' },
        { key: 'avatar', value: 'https://render.example/avatar.jpg' },
      ],
    });
    expect(parsed.render_url).toBe('https://render.example/transparent.png');
    expect(parsed.bust_url).toBe('https://render.example/inset.jpg');
    expect(parsed.avatar_url).toBe('https://render.example/avatar.jpg');
  });
});

describe('BlizzardService', () => {
  it('does not perform network requests when disabled', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const service = new BlizzardService({
      settings: makeSettings({ enabled: false, client_id: 'id', client_secret: 'sec', character_name: 'Theron' }),
      logger,
      fetchImpl: fetchMock,
    });
    const snap = await service.refresh();
    expect(snap.status).toBe('disabled');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches OAuth token once, parses character summary/stats/media, and tolerates missing sub-endpoints', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push(url);
      if (url === 'https://oauth.battle.net/token') {
        return jsonResponse({ access_token: 'tok-123', expires_in: 3600 });
      }
      if (url.includes('/profile/wow/character/theron-sturmsang?')) {
        return jsonResponse({
          name: 'Theron',
          surname: 'Sturmsang',
          level: 60,
          race: { name: 'Mensch' },
          character_class: { id: 2, name: 'Paladin' },
          active_spec: { name: 'Vergeltung' },
          ruleset: { name: 'Forever PvP' },
          active_title: { name: 'Oberster Kriegsfürst', display_string: 'Theron Sturmsang, Oberster Kriegsfürst' },
          guild: { name: 'Silberhand' },
          faction: { name: 'Allianz' },
          equipped_item_level: 64,
          average_item_level: 62,
          achievement_points: 1420,
          honorable_kills: 318,
          last_login_timestamp: 1700000000000,
        });
      }
      if (url.includes('/statistics?')) {
        return jsonResponse({
          health: 4280,
          power: 2150,
          power_type: { name: 'Mana' },
          stamina: { effective: 198 },
          strength: { effective: 164 },
          agility: { effective: 82 },
          intellect: { effective: 112 },
          armor: { effective: 5840 },
          melee_crit: { value: 18.42 },
          melee_haste: { value: 6.2 },
          attack_power: 492,
        });
      }
      if (url.includes('/character-media?')) {
        return jsonResponse({
          assets: [
            { key: 'avatar', value: 'https://render.example/avatar.jpg' },
            { key: 'main-raw', value: 'https://render.example/main.png' },
          ],
        });
      }
      if (url.includes('/equipment?')) {
        return jsonResponse({
          equipped_items: [
            { slot: { type: 'MAIN_HAND', name: 'Waffenhand' }, quality: { type: 'EPIC' }, name: 'Aschenbringer', item_level: 71 },
            { slot: { type: 'HEAD', name: 'Kopf' }, quality: { type: 'RARE' }, name: 'Helm der Ehre', item_level: 61 },
          ],
        });
      }
      if (url.includes('/professions?')) {
        return jsonResponse({
          primaries: [
            {
              profession: { name: 'Schmiedekunst' },
              tiers: [{ skill_points: 295, max_skill_points: 300 }],
            },
            {
              profession: { name: 'Bergbau' },
              tiers: [{ skill_points: 300, max_skill_points: 300 }],
            },
          ],
        });
      }
      if (url.includes('/specializations?')) {
        return jsonResponse({
          specialization_groups: [
            {
              is_active: true,
              specializations: [
                { specialization_name: 'Heilig', spent_points: 11 },
                { specialization_name: 'Schutz', spent_points: 7 },
                { specialization_name: 'Vergeltung', spent_points: 33 },
              ],
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    });

    const service = new BlizzardService({
      settings: makeSettings({
        enabled: true,
        client_id: 'cid',
        client_secret: 'csec',
        region: 'eu',
        character_name: 'Theron',
        character_surname: 'Sturmsang',
      }),
      logger,
      fetchImpl: fetchMock,
    });

    const snap1 = await service.refresh();
    expect(snap1.status).toBe('ok');
    expect(snap1.stale).toBe(false);
    expect(snap1.namespace).toBe('profile-forever-eu');
    expect(snap1.slug).toBe('theron-sturmsang');
    expect(snap1.character).toMatchObject({
      name: 'Theron',
      surname: 'Sturmsang',
      full_name: 'Theron Sturmsang',
      level: 60,
      class_name: 'Paladin',
      class_id: 2,
      spec: 'Vergeltung',
      talents: '11/7/33',
      guild: 'Silberhand',
      ruleset: 'Forever PvP',
      title: 'Oberster Kriegsfürst',
      title_display: 'Theron Sturmsang, Oberster Kriegsfürst',
      professions_summary: 'Schmiedekunst 295/300 · Bergbau 300/300',
      weapon: 'Aschenbringer',
      gear_summary: '2 Slots · Aschenbringer',
      equipped_ilvl: 64,
      avatar_url: 'https://render.example/avatar.jpg',
      render_url: 'https://render.example/main.png',
      stats: {
        health: 4280,
        power: 2150,
        power_type: 'Mana',
        stamina: 198,
        strength: 164,
        armor: 5840,
        crit_pct: 18.42,
      },
    });

    // Second refresh reuses cached OAuth token
    await service.refresh();
    const tokenCalls = calls.filter((c) => c === 'https://oauth.battle.net/token');
    expect(tokenCalls).toHaveLength(1);
  });

  it('retains stale character data on transient errors and includes level-10/logout hint on 404', async () => {
    let mode: 'ok' | 'err' | '404' = 'ok';
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oauth.battle.net/token') {
        return jsonResponse({ access_token: 'tok-xyz', expires_in: 3600 });
      }
      if (url.includes('/profile/wow/character/lyra-moon?')) {
        if (mode === 'ok') {
          return jsonResponse({ name: 'Lyra', surname: 'Moon', level: 24, character_class: { id: 8, name: 'Magier' } });
        }
        if (mode === '404') return jsonResponse({}, 404);
        return jsonResponse({}, 503);
      }
      return jsonResponse({}, 404);
    });

    const service = new BlizzardService({
      settings: makeSettings({
        enabled: true,
        client_id: 'cid',
        client_secret: 'csec',
        region: 'us',
        character_name: 'Lyra',
        character_surname: 'Moon',
      }),
      logger,
      fetchImpl: fetchMock,
    });

    const okSnap = await service.refresh();
    expect(okSnap.status).toBe('ok');
    expect(okSnap.character?.level).toBe(24);

    mode = 'err';
    const staleSnap = await service.refresh();
    expect(staleSnap.status).toBe('error');
    expect(staleSnap.stale).toBe(true);
    expect(staleSnap.character?.full_name).toBe('Lyra Moon');

    mode = '404';
    const notFoundSnap = await service.refresh();
    expect(notFoundSnap.status).toBe('not_found');
    expect(notFoundSnap.stale).toBe(true);
    expect(notFoundSnap.error).toContain('Level 10');
  });
});

describe('SettingsService blizzard secret masking', () => {
  it('masks client_secret as client_secret_set and preserves it on partial update', () => {
    const dir = makeTempDir();
    const svc = new SettingsService(join(dir, 'settings.yml'), DEFAULT_SETTINGS, logger);

    const { next } = svc.update({
      blizzard: {
        enabled: true,
        client_id: 'my-client',
        client_secret: 'super-secret-value',
        character_name: 'Arthas',
        character_surname: 'Menethil',
      },
    });
    expect(next.blizzard.client_secret).toBe('super-secret-value');

    const sanitized = svc.sanitized();
    expect((sanitized.blizzard as Record<string, unknown>).client_secret).toBeUndefined();
    expect(sanitized.blizzard.client_secret_set).toBe(true);

    // Updating another field preserves stored client_secret
    const updated = svc.update({
      blizzard: {
        interval: 300,
        client_secret_set: true,
      },
    });
    expect(updated.next.blizzard.client_secret).toBe('super-secret-value');
    expect(updated.next.blizzard.interval).toBe(300);
  });
});

describe('WoW Forever overlay templates & wow_hud rendering', () => {
  it('renders {{wow_*}} template tokens, evaluates wow_available, and draws wow_hud', () => {
    const layer = OverlayLayerSchema.parse({
      id: 'wow-text',
      name: 'WoW Text',
      kind: 'text',
      visible_when: 'wow_available',
      text: '{{wow_full_name}} Lv.{{wow_level}} {{wow_class}} · iLvl {{wow_ilvl}} · HP {{wow_hp}}',
    });

    const emptyCtx: LayerRenderContext = {
      width: 1920,
      height: 1080,
      nowMs: 1_000,
      blizzard: {
        status: 'disabled',
        stale: false,
        region: 'eu',
        namespace: 'profile-forever-eu',
        slug: '',
        fetched_at: null,
        error: null,
        character: null,
      },
    };
    expect(isLayerVisible(layer, emptyCtx)).toBe(false);

    const liveCtx: LayerRenderContext = {
      width: 1920,
      height: 1080,
      nowMs: 2_000,
      blizzard: {
        status: 'ok',
        stale: false,
        region: 'eu',
        namespace: 'profile-forever-eu',
        slug: 'theron-sturmsang',
        fetched_at: '2026-12-16T18:00:00Z',
        error: null,
        character: {
          name: 'Theron',
          surname: 'Sturmsang',
          full_name: 'Theron Sturmsang',
          level: 60,
          race: 'Mensch',
          class_name: 'Paladin',
          class_id: 2,
          spec: 'Vergeltung',
          talents: '11/7/33',
          guild: 'Silberhand',
          faction: 'Allianz',
          ruleset: 'Forever PvP',
          title: 'Oberster Kriegsfürst',
          title_display: 'Theron Sturmsang, Oberster Kriegsfürst',
          equipped_ilvl: 64,
          average_ilvl: 64,
          achievement_points: 1420,
          honorable_kills: 318,
          professions: [
            { name: 'Schmiedekunst', skill_points: 295, max_skill_points: 300, primary: true },
            { name: 'Bergbau', skill_points: 300, max_skill_points: 300, primary: true },
          ],
          professions_summary: 'Schmiedekunst 295/300 · Bergbau 300/300',
          weapon: 'Aschenbringer',
          offhand: null,
          gear_summary: '2 Slots · Aschenbringer',
          equipped_items: [
            { slot: 'MAIN_HAND', slot_name: 'Waffenhand', name: 'Aschenbringer', quality: 'EPIC', item_level: 71 },
          ],
          avatar_url: 'https://render.example/avatar.jpg',
          bust_url: 'https://render.example/inset.jpg',
          render_url: 'https://render.example/main-raw.png',
          last_login_at: null,
          stats: {
            health: 4280,
            power: 2150,
            power_type: 'Mana',
            stamina: 198,
            strength: 164,
            agility: 82,
            intellect: 112,
            armor: 5840,
            crit_pct: 18.4,
            haste_pct: 6.2,
            mastery_pct: 0,
            versatility_pct: 0,
            attack_power: 492,
            spell_power: 140,
          },
        },
      },
    };

    expect(isLayerVisible(layer, liveCtx)).toBe(true);
    const rendered = resolveLayerTemplates(layer.text, layer, liveCtx);
    expect(rendered).toBe('Theron Sturmsang Lv.60 Paladin · iLvl 64 · HP 4.280');

    const extraRendered = resolveLayerTemplates(
      '{{wow_title}} · {{wow_ruleset}} · {{wow_talents}} · {{wow_weapon}} · {{wow_professions}}',
      layer,
      liveCtx,
    );
    expect(extraRendered).toBe(
      'Oberster Kriegsfürst · Forever PvP · 11/7/33 · Aschenbringer · Schmiedekunst 295/300 · Bergbau 300/300',
    );

    const hudLayer = OverlayLayerSchema.parse({
      id: 'wow-hud',
      name: 'WoW HUD',
      kind: 'wow_hud',
      visible_when: 'wow_available',
      x: 5,
      y: 5,
      width: 30,
      height: 15,
    });
    const modelLayer = OverlayLayerSchema.parse({
      id: 'wow-model',
      name: 'WoW Modell',
      kind: 'wow_model',
      visible_when: 'wow_available',
      x: 70,
      y: 20,
      width: 24,
      height: 50,
      wow_media_variant: 'render',
      wow_flip_x: true,
      text: '{{wow_full_name}}',
    });
    const fakeImg = createCanvas(128, 256);
    const imgCtx = fakeImg.getContext('2d');
    imgCtx.fillStyle = '#f59e0b';
    imgCtx.fillRect(0, 0, 128, 256);

    const canvas = createCanvas(1280, 720);
    const ctx = canvas.getContext('2d');
    const renderer = new MultiLayerRenderer();
    const stats = renderer.render(ctx, [hudLayer, modelLayer], {
      ...liveCtx,
      width: 1280,
      height: 720,
      resolveRemoteImage: () => fakeImg,
    });
    expect(stats.activeLayers).toBe(2);
    expect(stats.renderedLayers).toBe(2);
  });
});
