import { afterEach, expect, it, vi } from 'vitest';
import { OrionClient, type OrionEvent } from '../src/core/orion/client.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('shares a session stream and delivers chat history and fresh gifts only', async () => {
  const highWatermark = '9007199254740993';
  const chat: OrionEvent[] = [];
  const gifts: OrionEvent[] = [];
  let streamSignal: AbortSignal | undefined;
  let disconnect: (() => void) | undefined;
  const request = vi.fn(async (url: URL, init: RequestInit) => {
    switch (url.pathname) {
      case '/v1/streamers':
        return Response.json([{ id: 'alice', handle: 'alice', active: true, live_status: 'live' }]);
      case '/v1/sessions':
        return Response.json([{ id: 'session-one', status: 'live' }]);
      case '/v1/sessions/session-one/events':
        return Response.json({ items: [
          { cursor: highWatermark, type: 'gift' },
          { cursor: '9007199254740992', type: 'chat', data: { comment: 'Hallo' } },
        ] });
      case '/v1/sessions/session-one/stream': {
        streamSignal = init.signal ?? undefined;
        const frame = (cursor: string, type: string, history = false) =>
          `id: ${cursor}\r\nevent: event\r\ndata: ${JSON.stringify({ cursor, type, history, data: {} })}\r\n\r\n`;
        const resumed = new Headers(init.headers).get('last-event-id') === '9007199254740996';
        const body = resumed ? frame('9007199254740997', 'gift') : frame(highWatermark, 'gift') + frame('9007199254740994', 'gift', true) +
          frame('9007199254740995', 'chat') + frame('9007199254740996', 'gift');
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body.slice(0, 27)));
            controller.enqueue(new TextEncoder().encode(body.slice(27)));
            disconnect = () => controller.close();
          },
        }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
      }
      default:
        throw new Error(`Unexpected request: ${url.pathname}`);
    }
  });
  vi.stubGlobal('fetch', request);
  const stopChat = new OrionClient('https://events.example/v1', 'gift-key')
    .subscribe('@Alice', 'chat', (event) => chat.push(event));
  const stopGifts = new OrionClient('https://events.example/v1', 'gift-key')
    .subscribe('alice', 'gift', (event) => gifts.push(event));
  try {
    await vi.waitFor(() => expect(gifts.map((event) => event.cursor)).toEqual(['9007199254740996']));
    expect(chat.map((event) => event.cursor)).toEqual(['9007199254740992', '9007199254740995']);
    expect(request.mock.calls.map(([url]) => url.pathname)).toEqual([
      '/v1/streamers', '/v1/sessions', '/v1/sessions/session-one/events', '/v1/sessions/session-one/stream',
    ]);
    expect(request.mock.lastCall?.[1].headers).toMatchObject({
      authorization: 'Bearer gift-key',
      'last-event-id': highWatermark,
    });
    stopChat();
    expect(streamSignal?.aborted).toBe(false);
    disconnect?.();
    await vi.waitFor(() => expect(gifts.map((event) => event.cursor))
      .toEqual(['9007199254740996', '9007199254740997']), { timeout: 8000 });
    expect(request.mock.lastCall?.[1].headers).toMatchObject({ 'last-event-id': '9007199254740996' });
    expect(request.mock.calls.filter(([url]) => url.pathname.endsWith('/events'))).toHaveLength(1);
  } finally {
    stopChat();
    stopGifts();
    disconnect?.();
  }
  expect(streamSignal?.aborted).toBe(true);
}, 10_000);

it('keeps the shared Orion token on its configured origin', () => {
  vi.stubEnv('RELAY_ORION_URL', 'https://orion.example/v1');
  vi.stubEnv('RELAY_ORION_TOKEN', 'shared-key');
  expect(() => new OrionClient('https://other.example/v1', '')).toThrow('API-Key');
});
