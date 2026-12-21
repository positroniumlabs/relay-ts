import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatBotService } from '../src/core/chatbot/service.js';
import { ChatbotPointsStore } from '../src/core/chatbot/points-store.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';
import { MatchStateTracker, sampleMatchSnapshot, emptyMatchSnapshot } from '../src/core/earnings/match.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';

afterEach(() => vi.useRealTimers());
function setup() {
  vi.useFakeTimers();
  const logger = pino({ level: 'silent' });
  const pointsPath = join(mkdtempSync(join(tmpdir(), 'relay-pk-')), 'points.json');
  const settings = ChatbotSettingsSchema.parse({
    enabled: true,
    command_prefix: '?',
    command_aliases: { wette: 'pk' },
    user_cooldown_seconds: 0,
    restream: { wette: true, claim: true, announce: true, next: true },
  });
  const messages: string[] = [];
  const current = { kind: 'file' as const, id: 'a', channel: 'file:a', label: 'Film A' };
  const bot = new ChatBotService({
    pointsPath,
    logger,
    getSettings: () => settings,
    quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
    playback: () => ({
      source: 'queue',
      playing: true,
      paused: false,
      position_seconds: null,
      duration_seconds: null,
      current,
      next: { ...current, label: 'Film B' },
      loop: 'off',
      queue_index: 0,
      held: false,
      updated_at: '',
    }),
    emitOverlayToast: (t) => messages.push(t.text),
  });
  Object.assign(bot, { activeVideoId: 'video', readerState: 'connected' });
  const bridge = bot.restream;
  const say = (text: string, channelId = 'a') =>
    bridge.handleMessage({
      text,
      channelId,
      displayName: channelId,
      id: text,
      kind: 'text',
      isModerator: false,
      isOwner: false,
      isSponsor: false,
      publishedAtMs: Date.now(),
    });
  bot.setUserPoints('a', 'a', 100);
  const match = sampleMatchSnapshot();
  return { bot, bridge, say, match, messages, logger, pointsPath, settings };
}

it('reserves once and settles winners and losers once despite duplicate finals', async () => {
  const { bot, bridge, say, match } = setup();
  bot.setUserPoints('b', 'b', 100);
  const tracker = new MatchStateTracker({ onChange: m => bridge.match(m) });
  tracker.reset(match.streamer_id);
  tracker.applyUpdate(match);
  say('?pk 1 101');
  say('?pk 1 40');
  say('?pk 2 50');
  say('?pk 2 20', 'b');
  expect(bot.store.getPoints('a')).toBe(60);
  const end = { ...match, status: 'finished' as const, active: false, outcome: 'won' as const };
  tracker.applyUpdate(end);
  expect(bot.store.getPoints('a')).toBe(140);
  bridge.match(end);
  expect(bot.store.getPoints('a')).toBe(140);
  expect(bot.store.getPoints('b')).toBe(80);
  await bot.shutdown();
});

it.each(['timeout', 'stop', 'reset', 'tie', 'disable', 'missing', 'zero'])(
  'refunds on %s',
  async (reason) => {
    const { bot, bridge, say, match, settings } = setup();
    bridge.match(match);
    say('?pk 1 40');
    expect(bot.store.getPoints('a')).toBe(60);
    if (reason === 'timeout') vi.advanceTimersByTime(136000);
    if (reason === 'stop') await bot.stop();
    if (reason === 'reset') bridge.match(emptyMatchSnapshot());
    if (reason === 'tie') bridge.match({ ...match, status: 'finished', outcome: 'tie' });
    if (reason === 'zero')
      bridge.match({
        ...match,
        status: 'finished',
        outcome: 'tie',
        self: { ...match.self!, score: 0 },
        opponents: [{ ...match.opponents[0]!, score: 0 }],
      });
    if (reason === 'missing') bridge.match({ ...match, status: 'finished', opponents: [] });
    if (reason === 'disable') {
      settings.restream.wette = false;
      bridge.reconcile();
    }
    expect(bot.store.getPoints('a')).toBe(100);
    await bot.shutdown();
  },
);

it('recovers persisted open bets exactly once after a crash', async () => {
  const { bot, bridge, say, match, logger, pointsPath } = setup();
  bridge.match(match);
  say('?pk 2 30');
  await bot.store.flush();
  const recovered = new ChatbotPointsStore(pointsPath, logger);
  expect(recovered.getPoints('a')).toBe(100);
  await recovered.flush();
  expect(new ChatbotPointsStore(pointsPath, logger).getPoints('a')).toBe(100);
});

it('ignores test gifts and duplicate claims, paying once at close', async () => {
  const { bot, bridge, say, messages } = setup();
  bridge.gift({ id: 'test', coins: 1000, is_test: true });
  bridge.gift({ id: 'small', coins: 999 });
  expect(messages).toHaveLength(0);
  bridge.gift({ id: 'gift', coins: 1000 });
  say('?claim');
  say('?claim');
  expect(bot.store.getPoints('a')).toBe(100);
  vi.advanceTimersByTime(30000);
  bridge.gift({ id: 'gift', coins: 1000 });
  expect(messages).toHaveLength(2);
  expect(bot.store.getPoints('a')).toBe(125);
  await bot.shutdown();
});

it('announces a source once and answers next from playback', async () => {
  const { bot, bridge, say, messages } = setup();
  bridge.reconcile();
  vi.advanceTimersByTime(6000);
  say('?next');
  expect(messages).toEqual(['Jetzt live: Film A', 'Als Nächstes: Film B']);
  await bot.shutdown();
});

it('keeps PK bet open across 60s unchanged score heartbeats and picks up active match on reconcile', async () => {
  const { bot, bridge, say, match, messages } = setup();
  const activeMatch = { ...match, updated_at_ms: Date.now(), self: { ...match.self!, score: 0 }, opponents: [{ ...match.opponents[0]!, score: 0 }], challenger: { ...match.opponents[0]!, score: 0 } };
  // Inject currentMatch provider to simulate YouTube chat connecting mid-match
  (bot as any).options.currentMatch = () => activeMatch;
  bridge.reconcile();
  expect(messages.some((m) => m.includes('PK: 1 = @relay_live, 2 = @rival_tv'))).toBe(true);

  // Advance 70s with periodic heartbeat calls while scores stay 0:0
  for (let i = 0; i < 3; i += 1) {
    vi.advanceTimersByTime(25_000);
    bridge.match({ ...activeMatch, updated_at_ms: Date.now() });
  }
  say('?pk 1 25');
  expect(bot.store.getPoints('a')).toBe(75);
  await bot.shutdown();
});

it('recovers from transient idle/reconnect resets, handles skewed timestamps, and allows 2v2 bets', async () => {
  const { bot, bridge, say, match } = setup();
  // Skewed timestamp (> 60 s old) & past ends_at on an explicitly active match must still open the bet
  const skewed = {
    ...match,
    battle_id: 'b-recover',
    updated_at_ms: Date.now() - 120_000,
    ends_at: new Date(Date.now() - 5_000).toISOString(),
    opponents: [{ username: 'opponent', display_name: null, score: 0 }],
    challenger: { username: 'opponent', display_name: null, score: 0 },
  };
  bridge.match(skewed);
  // Transient idle poll or reader reconnect must not permanently close the active battle_id
  bridge.match(emptyMatchSnapshot(match.streamer_id));
  bridge.match({
    ...skewed,
    updated_at_ms: Date.now(),
    opponents: [{ username: 'real_opp', display_name: 'Real Opp', score: 10 }],
    challenger: { username: 'real_opp', display_name: 'Real Opp', score: 10 },
  });
  say('?pk 2 30');
  expect(bot.store.getPoints('a')).toBe(70);

  // Settle finished match cleanly
  bridge.match({
    ...skewed,
    status: 'finished',
    active: false,
    outcome: 'lost',
    self: { ...match.self!, score: 100 },
    opponents: [{ username: 'real_opp', display_name: 'Real Opp', score: 200 }],
    challenger: { username: 'real_opp', display_name: 'Real Opp', score: 200 },
  });
  expect(bot.store.getPoints('a')).toBe(130);

  // 2v2 match with 2 sides (mode: '2v2', opponents.length === 1) also supports PK bets
  bridge.match({
    ...match,
    battle_id: 'b-2v2-bet',
    mode: '2v2',
    updated_at_ms: Date.now(),
  });
  say('?pk 1 20');
  expect(bot.store.getPoints('a')).toBe(110);
  await bot.shutdown();
});

it('enforces configurable PK bet cutoff minutes while settling earlier bets', async () => {
  const { bot, bridge, say, match, messages, settings } = setup();
  bot.setUserPoints('b', 'b', 100);
  settings.restream.bet_cutoff_minutes = 2;

  const now = Date.now();
  const earlyMatch = {
    ...match,
    battle_id: 'b-cutoff-1',
    started_at: new Date(now - 60_000).toISOString(),
    ends_at: new Date(now + 240_000).toISOString(),
    duration_seconds: 300,
    updated_at_ms: now,
  };
  bridge.match(earlyMatch);
  expect(messages.some((m) => m.includes('Annahme bis 2 Min.'))).toBe(true);

  // Within cutoff (1 min elapsed < 2 min): bet is accepted
  say('?pk 1 40', 'a');
  expect(bot.store.getPoints('a')).toBe(60);

  // Advance 62s -> 2 min 02 s elapsed (inside default 5s grace): late bet is still accepted
  vi.advanceTimersByTime(62_000);
  bot.setUserPoints('c', 'c', 100);
  bridge.match({ ...earlyMatch, updated_at_ms: Date.now() });
  say('?pk 1 30', 'c');
  expect(bot.store.getPoints('c')).toBe(70);

  // Advance 3s -> 2 min 05 s elapsed (>= cutoff + 5s grace): new bet is rejected
  vi.advanceTimersByTime(3_000);
  bridge.match({ ...earlyMatch, updated_at_ms: Date.now() });
  say('?pk 2 20', 'b');
  expect(bot.store.getPoints('b')).toBe(100);
  expect(messages.some((m) => m.includes('PK-Wettannahme geschlossen (nur bis 2 Min. im Match).'))).toBe(
    true,
  );

  // Earlier bets still win 2x when the match finishes
  bridge.match({
    ...earlyMatch,
    status: 'finished',
    active: false,
    outcome: 'won',
    updated_at_ms: Date.now(),
  });
  expect(bot.store.getPoints('a')).toBe(140);
  expect(bot.store.getPoints('c')).toBe(130);
  expect(bot.store.getPoints('b')).toBe(100);
  await bot.shutdown();
});

it('suppresses PK announcement when match already passed cutoff and uses detection time without started_at', async () => {
  const { bot, bridge, say, match, messages, settings } = setup();
  settings.restream.bet_cutoff_minutes = 1.5;

  const now = Date.now();
  bridge.match({
    ...match,
    battle_id: 'b-cutoff-late',
    started_at: new Date(now - 100_000).toISOString(),
    ends_at: new Date(now + 200_000).toISOString(),
    duration_seconds: 300,
    updated_at_ms: now,
  });
  expect(messages.some((m) => m.includes('PK: 1 ='))).toBe(false);

  say('?pk 1 20', 'a');
  expect(bot.store.getPoints('a')).toBe(100);
  expect(
    messages.some((m) => m.includes('PK-Wettannahme geschlossen (nur bis 1,5 Min. im Match).')),
  ).toBe(true);

  // Without started_at/ends_at, detection time starts the 1.5-min betting window
  messages.length = 0;
  bridge.match({
    ...match,
    battle_id: 'b-cutoff-fallback',
    started_at: null,
    ends_at: null,
    duration_seconds: null,
    updated_at_ms: Date.now(),
  });
  expect(messages.some((m) => m.includes('PK: 1 ='))).toBe(true);
  say('?pk 1 25', 'a');
  expect(bot.store.getPoints('a')).toBe(75);

  vi.advanceTimersByTime(95_000);
  bot.setUserPoints('b', 'b', 100);
  say('?pk 2 25', 'b');
  expect(bot.store.getPoints('b')).toBe(100);
  await bot.shutdown();
});

it('announces 4-player matches, pins side numbers across score sorting, and settles winner or tie', async () => {
  const { bot, bridge, say, match, messages } = setup();
  bot.setUserPoints('b', 'b', 100);
  bot.setUserPoints('c', 'c', 100);

  const fourPlayer = {
    ...match,
    battle_id: 'b-4p-bet',
    mode: 'team' as const,
    updated_at_ms: Date.now(),
    self: { username: 'alice', display_name: 'Alice', score: 10 },
    challenger: { username: 'bob', display_name: 'Bob', score: 20 },
    opponents: [
      { username: 'bob', display_name: 'Bob', score: 20 },
      { username: 'carol', display_name: 'Carol', score: 30 },
      { username: 'dave', display_name: 'Dave', score: 5 },
    ],
    outcome: 'losing' as const,
  };
  bridge.match(fourPlayer);
  expect(
    messages.some((m) =>
      m.includes('PK: 1 = @alice, 2 = @bob, 3 = @carol, 4 = @dave. ?pk <1–4> <Einsatz> · Gewinn 2×'),
    ),
  ).toBe(true);

  say('?pk 3 40', 'a'); // Carol = Side 3
  say('?pk 4 30', 'b'); // Dave = Side 4
  say('?pk 5 10', 'c'); // Invalid side 5
  expect(bot.store.getPoints('a')).toBe(60);
  expect(bot.store.getPoints('b')).toBe(70);
  expect(bot.store.getPoints('c')).toBe(100);

  // TokTracker re-sorts opponents by live score descending: Dave now first, Carol last
  bridge.match({
    ...fourPlayer,
    status: 'finished',
    active: false,
    updated_at_ms: Date.now(),
    self: { username: 'alice', display_name: 'Alice', score: 100 },
    challenger: { username: 'dave', display_name: 'Dave', score: 200 },
    opponents: [
      { username: 'dave', display_name: 'Dave', score: 200 },
      { username: 'carol', display_name: 'Carol', score: 500 },
      { username: 'bob', display_name: 'Bob', score: 150 },
    ],
  });
  expect(bot.store.getPoints('a')).toBe(140); // Carol (Side 3) won -> 60 + 80 = 140
  expect(bot.store.getPoints('b')).toBe(70);

  // Tie at rank #1 refunds bets cleanly
  bridge.match({ ...fourPlayer, battle_id: 'b-4p-tie', updated_at_ms: Date.now() });
  say('?pk 1 20', 'c');
  expect(bot.store.getPoints('c')).toBe(80);
  bridge.match({
    ...fourPlayer,
    battle_id: 'b-4p-tie',
    status: 'finished',
    active: false,
    updated_at_ms: Date.now(),
    self: { username: 'alice', display_name: 'Alice', score: 300 },
    opponents: [
      { username: 'bob', display_name: 'Bob', score: 300 },
      { username: 'carol', display_name: 'Carol', score: 100 },
      { username: 'dave', display_name: 'Dave', score: 0 },
    ],
  });
  expect(bot.store.getPoints('c')).toBe(100);

  // Early cancelled match refunds bets even when partial scores are non-zero
  messages.length = 0;
  bridge.match({ ...fourPlayer, battle_id: 'b-4p-cancel', updated_at_ms: Date.now() });
  say('?pk 1 40', 'a');
  expect(bot.store.getPoints('a')).toBe(100);
  bridge.match({
    ...fourPlayer,
    battle_id: 'b-4p-cancel',
    status: 'finished',
    active: false,
    cancelled: true,
    outcome: null,
    updated_at_ms: Date.now(),
    self: { username: 'alice', display_name: 'Alice', score: 900 },
    opponents: [
      { username: 'bob', display_name: 'Bob', score: 100 },
      { username: 'carol', display_name: 'Carol', score: 50 },
      { username: 'dave', display_name: 'Dave', score: 0 },
    ],
  });
  expect(bot.store.getPoints('a')).toBe(140);
  expect(messages.some((m) => m.includes('PK abgebrochen. Alle Einsätze wurden erstattet.'))).toBe(true);
  await bot.shutdown();
});

it('settles PK win when streamer supergirl wins 60:0 (and across webcast punish/finish 0:0 frames)', async () => {
  const { bot, bridge, say, match, messages } = setup();
  bot.setUserPoints('b', 'b', 100);

  // 1v1: supergirl wins 60:0 (opponent has 0 points)
  const sgMatch = {
    ...match,
    battle_id: 'b-supergirl-60',
    self: { username: 'supergirl', display_name: 'Supergirl', score: 0 },
    challenger: { username: 'rival_tv', display_name: 'Rival TV', score: 0 },
    opponents: [{ username: 'rival_tv', display_name: 'Rival TV', score: 0 }],
    outcome: 'tie' as const,
    updated_at_ms: Date.now(),
  };
  bridge.match(sgMatch);
  say('?pk 1 50', 'a');
  say('?pk 2 40', 'b');
  expect(bot.store.getPoints('a')).toBe(50);
  expect(bot.store.getPoints('b')).toBe(60);

  bridge.match({
    ...sgMatch,
    status: 'finished',
    active: false,
    self: { username: 'supergirl', display_name: 'Supergirl', score: 60 },
    challenger: { username: 'rival_tv', display_name: 'Rival TV', score: 0 },
    opponents: [{ username: 'rival_tv', display_name: 'Rival TV', score: 0 }],
    outcome: 'won',
    updated_at_ms: Date.now(),
  });
  expect(bot.store.getPoints('a')).toBe(150);
  expect(bot.store.getPoints('b')).toBe(60);
  expect(messages.some((m) => m.includes('PK: Seite 1 gewinnt!'))).toBe(true);

  // 1v1: opponent wins 60:0 while self has 0 points -> side 2 wins
  bridge.match({
    ...sgMatch,
    battle_id: 'b-opp-60',
    updated_at_ms: Date.now(),
  });
  say('?pk 2 30', 'b');
  expect(bot.store.getPoints('b')).toBe(30);
  bridge.match({
    ...sgMatch,
    battle_id: 'b-opp-60',
    status: 'finished',
    active: false,
    self: { username: 'supergirl', display_name: 'Supergirl', score: 0 },
    challenger: { username: 'rival_tv', display_name: 'Rival TV', score: 60 },
    opponents: [{ username: 'rival_tv', display_name: 'Rival TV', score: 60 }],
    outcome: 'lost',
    updated_at_ms: Date.now(),
  });
  expect(bot.store.getPoints('b')).toBe(90);

  // 2v2: supergirl team wins 60:0
  bridge.match({
    ...sgMatch,
    battle_id: 'b-sg-2v2-60',
    mode: '2v2',
    updated_at_ms: Date.now(),
  });
  say('?pk 1 25', 'a');
  expect(bot.store.getPoints('a')).toBe(125);
  bridge.match({
    ...sgMatch,
    battle_id: 'b-sg-2v2-60',
    mode: '2v2',
    status: 'finished',
    active: false,
    self: { username: 'supergirl', display_name: 'Supergirl & Mate', score: 60 },
    challenger: { username: 'rival_tv', display_name: 'Rival & Co', score: 0 },
    opponents: [{ username: 'rival_tv', display_name: 'Rival & Co', score: 0 }],
    outcome: 'won',
    updated_at_ms: Date.now(),
  });
  expect(bot.store.getPoints('a')).toBe(175);

  // Webcast flow: 60:0 active score followed by scoreless (0:0) punishStarted event via MatchStateTracker
  const tracker = new MatchStateTracker({ onChange: (m) => bridge.match(m) });
  tracker.reset(sgMatch.streamer_id);
  tracker.applyUpdate({ ...sgMatch, battle_id: 'b-sg-punish', source: 'webcast' }, undefined, Date.now());
  say('?pk 1 50', 'a');
  expect(bot.store.getPoints('a')).toBe(125);
  tracker.applyUpdate(
    {
      ...sgMatch,
      battle_id: 'b-sg-punish',
      source: 'webcast',
      self: { username: 'supergirl', display_name: 'Supergirl', score: 60 },
      challenger: { username: 'rival_tv', display_name: 'Rival TV', score: 0 },
      opponents: [{ username: 'rival_tv', display_name: 'Rival TV', score: 0 }],
      outcome: 'winning',
      updated_at_ms: Date.now() + 1000,
    },
    undefined,
    Date.now() + 1000,
  );
  // TikTok LinkMicBattle punishStarted arrives without scores (0:0)
  tracker.applyUpdate(
    {
      ...sgMatch,
      battle_id: 'b-sg-punish',
      source: 'webcast',
      status: 'punish',
      self: { username: 'supergirl', display_name: 'Supergirl', score: 0 },
      challenger: { username: 'rival_tv', display_name: 'Rival TV', score: 0 },
      opponents: [{ username: 'rival_tv', display_name: 'Rival TV', score: 0 }],
      outcome: 'tie',
      updated_at_ms: Date.now() + 2000,
    },
    undefined,
    Date.now() + 2000,
  );
  expect(bot.store.getPoints('a')).toBe(225);
  await bot.shutdown();
});

it('announces PK cutoff in chat only when Nightbot is sending and cancels timer on early finish', async () => {
  vi.useFakeTimers();
  const logger = pino({ level: 'silent' });
  const pointsPath = join(mkdtempSync(join(tmpdir(), 'relay-pk-nb-')), 'points.json');
  const settings = ChatbotSettingsSchema.parse({
    enabled: true,
    output_mode: 'chat',
    chat_provider: 'nightbot',
    dry_run: true,
    restream: { wette: true, bet_cutoff_minutes: 2 },
  });
  const enqueued: Array<{ text: string; outputMode?: string }> = [];
  const bot = new ChatBotService({
    pointsPath,
    logger,
    getSettings: () => settings,
    quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
  });
  Object.assign(bot, { activeVideoId: 'video', readerState: 'connected' });
  const origEnqueue = bot.sender.enqueue.bind(bot.sender);
  vi.spyOn(bot.sender, 'enqueue').mockImplementation((reply) => {
    enqueued.push({ text: reply.text, outputMode: reply.outputMode });
    origEnqueue(reply);
  });

  const now = Date.now();
  const match = {
    ...sampleMatchSnapshot(now),
    battle_id: 'b-nb-cutoff',
    started_at: new Date(now - 30_000).toISOString(),
    ends_at: new Date(now + 270_000).toISOString(),
    duration_seconds: 300,
    updated_at_ms: now,
  };
  bot.restream.match(match);
  expect(enqueued).toHaveLength(1);
  expect(enqueued[0]?.text).toContain('Annahme bis 2 Min.');

  // Advance remaining 90s -> cutoff expires -> Nightbot announces in chat
  vi.advanceTimersByTime(90_000);
  expect(enqueued).toHaveLength(2);
  expect(enqueued[1]?.text).toBe('PK-Wettannahme geschlossen (2 Min. erreicht).');

  // With youtube_api provider in chat mode, cutoff announcement is NOT sent to chat
  enqueued.length = 0;
  settings.chat_provider = 'youtube_api';
  const now2 = Date.now();
  bot.restream.match({
    ...match,
    battle_id: 'b-yt-cutoff',
    started_at: new Date(now2 - 30_000).toISOString(),
    ends_at: new Date(now2 + 270_000).toISOString(),
    updated_at_ms: now2,
  });
  expect(enqueued).toHaveLength(1);
  vi.advanceTimersByTime(90_000);
  expect(enqueued).toHaveLength(1);

  // With Nightbot, early match finish cancels the pending cutoff announcement
  enqueued.length = 0;
  settings.chat_provider = 'nightbot';
  const now3 = Date.now();
  bot.restream.match({
    ...match,
    battle_id: 'b-nb-early-end',
    started_at: new Date(now3 - 30_000).toISOString(),
    ends_at: new Date(now3 + 270_000).toISOString(),
    updated_at_ms: now3,
  });
  expect(enqueued).toHaveLength(1);
  bot.restream.match({
    ...match,
    battle_id: 'b-nb-early-end',
    status: 'finished',
    active: false,
    updated_at_ms: now3 + 5_000,
  });
  vi.advanceTimersByTime(95_000);
  expect(enqueued).toHaveLength(1);

  await bot.shutdown();
});

it('extends PK cutoff with grace period from relay delay_seconds while keeping closing notice on time and stopping at match end', async () => {
  vi.useFakeTimers();
  const logger = pino({ level: 'silent' });
  const pointsPath = join(mkdtempSync(join(tmpdir(), 'relay-pk-grace-')), 'points.json');
  const settings = ChatbotSettingsSchema.parse({
    enabled: true,
    output_mode: 'chat',
    chat_provider: 'nightbot',
    dry_run: true,
    user_cooldown_seconds: 0,
    restream: { wette: true, bet_cutoff_minutes: 2 },
  });
  let delaySeconds = 12;
  const enqueued: string[] = [];
  const bot = new ChatBotService({
    pointsPath,
    logger,
    getSettings: () => settings,
    quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
    relayStatus: () =>
      ({ relay: { delay_seconds: delaySeconds }, uptime_seconds: 0, chat: { viewers: null } }) as never,
  });
  Object.assign(bot, { activeVideoId: 'video', readerState: 'connected' });
  const origEnqueue = bot.sender.enqueue.bind(bot.sender);
  vi.spyOn(bot.sender, 'enqueue').mockImplementation((reply) => {
    enqueued.push(reply.text);
    origEnqueue(reply);
  });
  const say = (text: string, channelId: string) =>
    bot.restream.handleMessage({
      text,
      channelId,
      displayName: channelId,
      id: `${channelId}:${text}:${Date.now()}`,
      kind: 'text',
      isModerator: false,
      isOwner: false,
      isSponsor: false,
      publishedAtMs: Date.now(),
    });
  for (const id of ['u1', 'u2', 'u3', 'u4']) bot.setUserPoints(id, id, 100);

  const now = Date.now();
  const m = {
    ...sampleMatchSnapshot(now),
    battle_id: 'b-grace-delay',
    started_at: new Date(now).toISOString(),
    ends_at: new Date(now + 300_000).toISOString(),
    duration_seconds: 300,
    updated_at_ms: now,
  };
  bot.restream.match(m);

  // Cutoff announcement still triggers exactly at 2 min (120 s)
  vi.advanceTimersByTime(120_000);
  expect(enqueued).toContain('PK-Wettannahme geschlossen (2 Min. erreicht).');

  // With delay_seconds = 12, grace period is 12 s: bet at +10 s is accepted
  vi.advanceTimersByTime(10_000);
  bot.restream.match({ ...m, updated_at_ms: Date.now() });
  say('!wette 1 25', 'u1');
  expect(bot.store.getPoints('u1')).toBe(75);

  // At +12 s (cutoff + grace), new bet is rejected
  vi.advanceTimersByTime(2_000);
  bot.restream.match({ ...m, updated_at_ms: Date.now() });
  say('!wette 2 25', 'u2');
  expect(bot.store.getPoints('u2')).toBe(100);
  expect(enqueued.some((m) => m.includes('PK-Wettannahme geschlossen (nur bis 2 Min. im Match).'))).toBe(true);

  // Finished match must reject bets even while inside the grace period
  delaySeconds = 0;
  const now2 = Date.now();
  const m2 = {
    ...sampleMatchSnapshot(now2),
    battle_id: 'b-grace-ended',
    started_at: new Date(now2).toISOString(),
    ends_at: new Date(now2 + 300_000).toISOString(),
    duration_seconds: 300,
    updated_at_ms: now2,
  };
  bot.restream.match(m2);
  vi.advanceTimersByTime(121_000);
  bot.restream.match({
    ...m2,
    status: 'finished',
    active: false,
    outcome: 'won',
    updated_at_ms: Date.now(),
  });
  say('!wette 1 20', 'u3');
  expect(bot.store.getPoints('u3')).toBe(100);

  // Expired match deadline must reject bets even while inside the grace period
  const now3 = Date.now();
  const m3 = {
    ...sampleMatchSnapshot(now3),
    battle_id: 'b-grace-deadline',
    started_at: new Date(now3).toISOString(),
    ends_at: new Date(now3 + 123_000).toISOString(),
    duration_seconds: 123,
    updated_at_ms: now3,
  };
  bot.restream.match(m3);
  vi.advanceTimersByTime(123_000);
  say('!wette 1 20', 'u4');
  expect(bot.store.getPoints('u4')).toBe(100);
  expect(enqueued.filter((m) => m.includes('Keine offene PK-Wette.'))).toHaveLength(2);

  await bot.shutdown();
});
