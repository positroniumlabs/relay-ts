import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, expect, it } from 'vitest';
import { ChatbotPointsStore } from '../src/core/chatbot/points-store.js';
import { ChatBotService } from '../src/core/chatbot/service.js';
import { ChatbotSettingsSchema } from '../src/core/config/schema.js';
import { YouTubeQuotaTracker } from '../src/core/youtube/quota-tracker.js';

const logger = pino({ level: 'silent' });
const dirs: string[] = [];
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-bets-'));
  dirs.push(dir);
  const path = join(dir, 'points.json');
  const reload = () => new ChatbotPointsStore(path, logger);
  const store = reload();
  for (const user of ['A', 'B', 'C']) store.setPoints(user, user, 100);
  store.longbets.manage(
    {
      action: 'create',
      question: 'Wer?',
      options: ['Rot', 'Blau', 'Grün'],
      min: 1,
      max: 100,
      closes_at: 100,
    },
    1,
    2,
  );
  return { store, reload, path, book: store.longbets };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('persists stakes and locks with balances and pays every point exactly once', async () => {
  const { store, reload, path, book } = setup();
  book.place(1, 1, '10%', 'A', 2, 'P');
  book.place(1, 1, '20', 'B', 2, 'P');
  book.place(1, 2, '11', 'C', 2, 'P');
  expect(() => book.place(1, 2, '5', 'A', 3, 'P')).toThrow();
  expect(book.list(3)[0]).not.toHaveProperty('stakes');
  await store.flush();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const next = reload();
  expect(next.getPoints('A')).toBe(90);
  expect(next.longbets.mine('A', 4)[0]).toContain('Rot');
  next.longbets.manage({ action: 'lock', id: 1 }, 5, 2);
  expect(() => next.longbets.place(1, 1, '1', 'D', 6, 'P')).toThrow(/geschlossen/);
  await next.flush();
  const locked = reload();
  expect(locked.longbets.list(7)[0]?.status).toBe('locked');
  const resolve = { action: 'resolve', id: 1, option: 1 } as const;
  locked.longbets.manage(resolve, 8, 2);
  await locked.flush();
  const paid = reload();
  expect(['A', 'B', 'C'].map((id) => paid.getPoints(id))).toEqual([103, 108, 89]);
  expect(() => paid.longbets.manage(resolve, 9, 2)).toThrow();
  expect(() => paid.longbets.manage({ action: 'cancel', id: 1 }, 9, 2)).toThrow();
  expect(paid.pointHistory('A')[0]?.delta).toBe(13);
});
it.each(['cancel', 'one', 'none'])('refunds %s and enforces deadlines', async (mode) => {
  const { store, reload, book } = setup();
  book.place(1, 1, 'half', 'A', 5, 'P');
  book.place(1, mode === 'one' ? 1 : 2, 'all', 'B', 5, 'P');
  expect(book.list(100)[0]?.status).toBe('locked');
  expect(() => book.place(1, 1, '2', 'C', 100, 'P')).toThrow(/geschlossen/);
  book.manage(
    mode === 'cancel'
      ? { action: 'cancel', id: 1 }
      : { action: 'resolve', id: 1, option: mode === 'one' ? 1 : 3 },
    101,
    2,
  );
  await store.flush();
  const paid = reload();
  expect(paid.longbets.list(102)[0]?.refunded).toBe(true);
  expect([paid.getPoints('A'), paid.getPoints('B')]).toEqual([100, 100]);
});
it('checks aliases and moderation, isolates failed notifications', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-bets-'));
  dirs.push(dir);
  const settings = ChatbotSettingsSchema.parse({
    enabled: true,
    allowlist_enabled: false,
    longbets: { enabled: true },
    command_aliases: { langwette: 'tippab' },
  });
  expect(
    ChatbotSettingsSchema.safeParse({ ...settings, command_aliases: { langwette: 'points' } })
      .success,
  ).toBe(false);
  const service = new ChatBotService({
    pointsPath: join(dir, 'points.json'),
    logger,
    getSettings: () => settings,
    quotaTracker: new YouTubeQuotaTracker({ now: Date.now, dailyCreditLimit: () => 0 }),
    emitLongBets: () => {
      throw Error('offline');
    },
    emitOverlayToast: () => {
      throw Error('offline');
    },
  });
  service['activeVideoId'] = 'test';
  function chat(text: string, isModerator = false) {
    service['handleIncomingMessage']({
      id: text,
      text,
      channelId: 'A',
      displayName: 'Anna',
      kind: 'text',
      isModerator,
      isOwner: false,
      isSponsor: false,
      publishedAtMs: 1,
    });
  }
  const create = '!wettadmin create Wer? | A | B';
  chat(create);
  expect(service.status().longbets).toHaveLength(0);
  chat('!wettadmin create Wer? | A | B | @kein-datum', true);
  expect(service.status().longbets).toHaveLength(0);
  chat(create, true);
  service.setUserPoints('A', 'Anna', 100);
  chat('!tippab #1 2 50');
  expect(service.store.getPoints('A')).toBe(50);
  chat('!wettadmin cancel 1', true);
  expect(service.store.getPoints('A')).toBe(100);
  await service.shutdown();
});
