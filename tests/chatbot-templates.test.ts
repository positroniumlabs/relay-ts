import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatBotService } from '../src/core/chatbot/service.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';
import { sampleMatchSnapshot } from '../src/core/earnings/match.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';
import {
  CHATBOT_MESSAGE_TEMPLATES,
  cleanChatbotMessageTemplates,
  formatChatbotMessage,
  previewChatbotMessage,
  renderChatbotTemplate,
} from '../src/shared/chatbot-templates.js';

const logger = pino({ level: 'silent' });
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('chatbot-templates', () => {
  it('formats large point amounts in replies without rounding them', () => {
    const reply = formatChatbotMessage('points', { points: '{{points}} {{currency}}' }, {
      points: 1_250_001,
      currency: 'Coins',
    });
    expect(reply).toBe('1,250001 x 10^6 Coins');
  });

  it('renders single-pass templates without expanding tokens inside user values', () => {
    const rendered = renderChatbotTemplate('{{user}} -> {{points}} {{currency}}', {
      user: '@{{points}}',
      points: 42,
      currency: 'Sterne',
    });
    expect(rendered).toBe('@{{points}} -> 42 Sterne');
  });

  it('cleans empty and default entries and previews with active currency and aliases', () => {
    const cleaned = cleanChatbotMessageTemplates({
      points: '   ',
      top: 'Top {{currency}}: {{list}}',
      uptime: 'Laufzeit {{hours}}h {{minutes}}m',
    });
    expect(cleaned).toEqual({ uptime: 'Laufzeit {{hours}}h {{minutes}}m' });

    const preview = previewChatbotMessage('heist_start', 'Raub von {{user}}: {{command}} ({{amount}} {{currency}})', {
      currency: 'Taler',
      prefix: '?',
      aliases: { heist: 'raub' },
    });
    expect(preview).toBe('Raub von @MaxLive: ?raub (100 Taler)');
  });

  it('validates command_templates in ChatbotSettingsSchema and keeps every template ID unique', () => {
    const ids = CHATBOT_MESSAGE_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);

    const parsed = ChatbotSettingsSchema.parse({
      command_templates: {
        points: 'Kontostand von {{user}}: {{points}} {{currency}}!',
        uptime: 'Online seit {{hours}}h {{minutes}}m',
      },
    });
    expect(parsed.command_templates.points).toBe('Kontostand von {{user}}: {{points}} {{currency}}!');
    expect(parsed.command_templates.uptime).toBe('Online seit {{hours}}h {{minutes}}m');

    expect(
      ChatbotSettingsSchema.safeParse({
        command_templates: { points: 'x'.repeat(241) },
      }).success,
    ).toBe(false);
  });

  it('applies custom templates across points, games, minigames, restream, viewer, community, and longbets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-tpl-'));
    dirs.push(dir);
    const sent: string[] = [];
    const settings = ChatbotSettingsSchema.parse({
      enabled: true,
      allowlist_enabled: false,
      currency_name: 'Taler',
      points_per_interval: 0,
      user_cooldown_seconds: 0,
      viewer: { song: true, wunsch: true, help: true },
      minigames: { daily: true, streak: true },
      longbets: { enabled: true },
      restream: { streamer: true, uptime: true, wette: true },
      community: {
        shop: [{ name: 'Horn', alias: 'h', kind: 'sound', target_id: 'horn', price: 10 }],
      },
      command_templates: {
        points: '[Konto] {{user}} => {{points}} {{currency}}',
        addpoints: '[Mod] {{target}} = {{points}} {{currency}}',
        gamble_win: '[Wurf {{roll}}] {{user}} +{{delta}} => {{points}} {{currency}}',
        daily: '[Bonus] {{user}} +{{points}} ({{streak}} {{days_label}})',
        streamer: '[Live] {{label}}',
        uptime: '[Zeit] {{hours}}:{{minutes}}:{{seconds}}',
        wette_open: '[PK] {{sides}} via {{command}} {{range}}',
        wette_placed: '[PK-Tipp] {{user}} -> S{{side}} ({{amount}} {{currency}})',
        song_playing: '[Musik] {{title}}',
        wunsch_submitted: '[Wunsch] {{user}} will @{{handle}} ({{cost}})',
        help_prefix: 'Hilfe -> ',
        shop_redeem: '[Kauf] {{user}}: {{item}} ({{price}} {{currency}})',
        langwette_joined: '[Lang] {{user}} #{{id}} {{option}} ({{amount}})',
        wettadmin_created: '[Neu #{{id}}] {{question}}',
      },
    });

    const service = new ChatBotService({
      pointsPath: join(dir, 'points.json'),
      logger,
      getSettings: () => settings,
      quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
      playback: () => ({
        source: 'queue',
        playing: true,
        paused: false,
        position_seconds: null,
        duration_seconds: null,
        current: { kind: 'file', id: '1', channel: 'file:1', label: 'DJ Test' },
        next: null,
        loop: 'off',
        queue_index: 0,
        held: false,
        updated_at: '',
      }),
      relayStatus: () => ({ uptime_seconds: 3665, chat: { viewers: 10 } }) as never,
      soundboard: () => ({
        enabled: true,
        attached: true,
        music: { name: 'Track A', paused: false, position: 10, duration: 60 },
        sounds: [{ id: 'horn', name: 'Horn' }],
      }) as never,
      runCommunityReward: async () => {},
      emitOverlayToast: (toast) => sent.push(toast.text),
      now: () => 1_700_000_000_000,
    });
    Object.assign(service, { activeVideoId: 'vid', readerState: 'connected' });
    Object.assign(service.games, { rng: () => 0.8 });

    const chat = (text: string, isModerator = false) =>
      service['handleIncomingMessage']({
        id: `${text}:${sent.length}`,
        text,
        channelId: 'U1',
        displayName: 'MaxLive',
        kind: 'text',
        isModerator,
        isOwner: false,
        isSponsor: false,
        publishedAtMs: 1_700_000_000_000,
      });

    service.setUserPoints('U1', 'MaxLive', 200);
    chat('!points');
    chat('!addpoints MaxLive 50', true);
    chat('!gamble 20');
    chat('!daily');
    chat('!streamer');
    chat('!uptime');
    chat('!song');
    chat('!wunsch @other_live');
    chat('!help');
    chat('!einlösen horn');

    service.restream.match(sampleMatchSnapshot(1_700_000_000_000));
    chat('!wette 1 10');

    chat('!wettadmin create Wer? | Rot | Blau', true);
    await service.store.flush();
    chat('!langwette 1 1 10');
    await service.store.flush();

    expect(sent).toContain('[Konto] @MaxLive => 200 Taler');
    expect(sent).toContain('[Mod] @MaxLive = 250 Taler');
    expect(sent).toContain('[Wurf 81] @MaxLive +20 => 270 Taler');
    expect(sent.some((m) => m.startsWith('[Bonus] @MaxLive +50 (1 Tag)'))).toBe(true);
    expect(sent).toContain('[Live] DJ Test');
    expect(sent).toContain('[Zeit] 1:1:5');
    expect(sent).toContain('[Musik] Track A');
    expect(sent).toContain('[Wunsch] @MaxLive will @other_live (100 Taler)');
    expect(sent.some((m) => m.startsWith('Hilfe -> '))).toBe(true);
    expect(sent).toContain('[Kauf] @MaxLive: Horn (10 Taler)');
    expect(sent.some((m) => m.startsWith('[PK] 1 = @'))).toBe(true);
    expect(sent).toContain('[PK-Tipp] @MaxLive -> S1 (10 Taler)');
    expect(sent).toContain('[Neu #1] Wer?');
    expect(sent).toContain('[Lang] MaxLive #1 Rot (10)');

    await service.shutdown();
  });
});
