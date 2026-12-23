import { afterEach, expect, it, vi } from 'vitest';
import { OrionClient, OrionEventFeed } from '../src/core/orion/client.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses string cursors and skips backfilled gifts when following an Orion session', async () => {
  const requests: URL[] = [];
  const cursor = '9007199254740993';
  const nextCursor = '9007199254740995';
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    requests.push(url);
    if (url.pathname === '/v1/streamers') {
      return Response.json([{ id: 'alice', handle: 'alice', active: true, live_status: 'live' }]);
    }
    if (url.pathname === '/v1/sessions') {
      return Response.json([{ id: 'session-one', status: 'live' }]);
    }
    if (url.searchParams.get('order') === 'desc') {
      return Response.json({ items: [{ cursor }], next_cursor: cursor });
    }
    return Response.json({
      items: [
        { cursor: '9007199254740994', history: true, data: { deltaDiamonds: 20 } },
        { cursor: nextCursor, history: false, data: { deltaDiamonds: 2, deltaRepeatCount: 2 } },
      ],
      next_cursor: nextCursor,
    });
  }));

  const client = new OrionClient('https://events.example/v1', 'gift-key');
  const feed = new OrionEventFeed();
  expect(await feed.poll(client, '@Alice', 'gift')).toEqual([]);
  expect(await feed.poll(client, '@Alice', 'gift')).toEqual([
    expect.objectContaining({ cursor: nextCursor, data: { deltaDiamonds: 2, deltaRepeatCount: 2 } }),
  ]);
  expect(requests.map((url) => url.pathname)).toEqual([
    '/v1/streamers', '/v1/sessions', '/v1/sessions/session-one/events', '/v1/sessions/session-one/events',
  ]);
  expect(requests.at(-1)?.searchParams.get('cursor')).toBe(cursor);
});

it('keeps the shared Orion token on its configured origin', () => {
  vi.stubEnv('RELAY_ORION_URL', 'https://orion.example/v1');
  vi.stubEnv('RELAY_ORION_TOKEN', 'shared-key');
  expect(() => new OrionClient('https://other.example/v1', '')).toThrow('API-Key');
});
