import { expect, it, vi } from 'vitest';
import { setup } from './chatbot-fixture.js';

it('credits each eligible active channel once and persists the airdrop in its ledger', async () => {
  const { bot, say, settings, toasts, create } = setup();
  settings.admin_allowlist_enabled = true;
  settings.admin_allowlist_channels = ['admin'];

  say('Hallo', 'inactive');
  vi.advanceTimersByTime(600_001);
  say('Hallo', 'alice');
  say('Noch da', 'alice');
  say('Hallo', 'bob');
  say('Hallo', 'blocked');
  settings.blacklist_channels = ['blocked'];
  bot.setUserPoints('alice', 'alice', 20);
  bot.setUserPoints('offline', 'offline', 30);

  say('?airdrop 50', 'alice');
  expect(bot.store.getPoints('alice')).toBe(20);
  say('?airdrop 50', 'admin');

  expect(bot.store.getPoints('alice')).toBe(70);
  expect(bot.store.getPoints('bob')).toBe(50);
  expect(bot.store.getPoints('admin')).toBe(0);
  expect(bot.store.getPoints('inactive')).toBe(0);
  expect(bot.store.getPoints('blocked')).toBe(0);
  expect(bot.store.getPoints('offline')).toBe(30);
  expect(toasts.at(-1)?.text).toContain('an 2 aktive Chatter');

  await bot.store.flush();
  expect(create().bot.store.pointHistory('alice')[0]).toMatchObject({
    delta: 50, balance: 70, reason: 'airdrop',
  });
});

it('reports an empty chat and rejects invalid amounts', () => {
  const { bot, say, settings, toasts } = setup();
  settings.admin_allowlist_channels = ['admin'];

  say('?airdrop 10', 'admin');
  expect(toasts.at(-1)?.text).toContain('keine Chatter aktiv');
  say('Hallo', 'alice');

  for (const amount of ['', '0', '-1', '1.5', '1e2', '1000000001', '5 extra']) {
    say(`?airdrop ${amount}`, 'admin');
    expect(toasts.at(-1)?.text).toContain('Nutzung: ?airdrop');
  }
  expect(bot.store.getPoints('alice')).toBe(0);
});
