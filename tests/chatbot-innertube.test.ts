import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  InnerTubeChatReader,
  parseInnerTubeBootstrap,
  parseInnerTubeLiveChatResponse,
} from '../src/core/chatbot/innertube-reader.js';
import type { YouTubeInnerTubeMessage } from '../src/core/chatbot/types.js';

const logger = pino({ level: 'silent' });

describe('parseInnerTubeBootstrap', () => {
  it('extracts apiKey, clientVersion, and continuation from /live_chat HTML', () => {
    const html = `
      <script>
        ytcfg.set({"INNERTUBE_API_KEY":"AIzaTestKey123","INNERTUBE_CLIENT_VERSION":"2.20261201.01.00"});
      </script>
      <script>
        window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"invalidationContinuationData":{"continuation":"CONT_TOKEN_1","timeoutMs":5000}}]}}};
      </script>
    `;
    expect(parseInnerTubeBootstrap(html)).toEqual({
      apiKey: 'AIzaTestKey123',
      clientVersion: '2.20261201.01.00',
      continuation: 'CONT_TOKEN_1',
    });
  });

  it('extracts continuation from /watch HTML fallback structure', () => {
    const html = `
      <script>
        {"INNERTUBE_API_KEY":"KEY_WATCH","INNERTUBE_CLIENT_VERSION":"2.20261201.02.00"}
      </script>
      <script>
        var ytInitialData = {"contents":{"twoColumnWatchNextResults":{"conversationBar":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"WATCH_CONT","timeoutMs":4000}}]}}}}};
      </script>
    `;
    expect(parseInnerTubeBootstrap(html)).toEqual({
      apiKey: 'KEY_WATCH',
      clientVersion: '2.20261201.02.00',
      continuation: 'WATCH_CONT',
    });
  });

  it('returns null when bootstrap data is missing', () => {
    expect(parseInnerTubeBootstrap('<html><body>no chat</body></html>')).toBeNull();
  });
});

describe('parseInnerTubeLiveChatResponse', () => {
  it('parses text messages, emoji shortcuts, badges, super chats, and memberships', () => {
    const payload = {
      continuationContents: {
        liveChatContinuation: {
          continuations: [{ timedContinuationData: { continuation: 'NEXT_CONT', timeoutMs: 3500 } }],
          actions: [
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'msg-1',
                    timestampUsec: '1766268000000000',
                    authorExternalChannelId: 'UC_USER_1',
                    authorName: { simpleText: 'Alice' },
                    authorBadges: [
                      { liveChatAuthorBadgeRenderer: { icon: { iconType: 'MODERATOR' } } },
                      { liveChatAuthorBadgeRenderer: { tooltip: 'Member (6 months)' } },
                    ],
                    message: {
                      runs: [{ text: '!gamble 50 ' }, { emoji: { shortcuts: [':dice:'] } }],
                    },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatPaidMessageRenderer: {
                    id: 'msg-2',
                    timestampUsec: '1766268005000000',
                    authorExternalChannelId: 'UC_USER_2',
                    authorName: { simpleText: 'Bob' },
                    purchaseAmountText: { simpleText: '5,00 €' },
                    message: { runs: [{ text: 'Nice stream!' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatMembershipItemRenderer: {
                    id: 'msg-3',
                    timestampUsec: '1766268009000000',
                    authorExternalChannelId: 'UC_USER_3',
                    authorName: { simpleText: 'Charlie' },
                    headerSubtext: { runs: [{ text: 'Welcome to Channel!' }] },
                  },
                },
              },
            },
          ],
        },
      },
    };

    const parsed = parseInnerTubeLiveChatResponse(payload, 999);
    expect(parsed).not.toBeNull();
    expect(parsed!.continuation).toBe('NEXT_CONT');
    expect(parsed!.timeoutMs).toBe(3500);
    expect(parsed!.messages).toEqual<YouTubeInnerTubeMessage[]>([
      {
        id: 'msg-1',
        kind: 'text',
        channelId: 'UC_USER_1',
        displayName: 'Alice',
        text: '!gamble 50 :dice:',
        isOwner: false,
        isModerator: true,
        isSponsor: true,
        publishedAtMs: 1766268000000,
      },
      {
        id: 'msg-2',
        kind: 'super_chat',
        channelId: 'UC_USER_2',
        displayName: 'Bob',
        text: 'Nice stream!',
        isOwner: false,
        isModerator: false,
        isSponsor: false,
        publishedAtMs: 1766268005000,
        superChatAmount: '5,00 €',
      },
      {
        id: 'msg-3',
        kind: 'membership',
        channelId: 'UC_USER_3',
        displayName: 'Charlie',
        text: 'Welcome to Channel!',
        isOwner: false,
        isModerator: false,
        isSponsor: false,
        publishedAtMs: 1766268009000,
      },
    ]);
  });

  it('returns null on unexpected payload shapes', () => {
    expect(parseInnerTubeLiveChatResponse({ unexpected: true })).toBeNull();
  });
});

describe('InnerTubeChatReader', () => {
  const bootstrapHtml = `
      <script>{"INNERTUBE_API_KEY":"API_K","INNERTUBE_CLIENT_VERSION":"2.1"}</script>
      <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{"continuations":[{"timedContinuationData":{"continuation":"C1","timeoutMs":10}}]}}};</script>
    `;

  it('shortens dashboard waits for a running bot and slows down after quiet periods', async () => {
    vi.useFakeTimers();
    const polls: number[] = [];
    const reader = new InnerTubeChatReader({
      videoId: 'vid123', logger, onMessage: vi.fn(),
      fetchImpl: async (_url, init) => {
        if (init?.method !== 'POST') return new Response(bootstrapHtml);
        polls.push(Date.now());
        return Response.json({ continuationContents: { liveChatContinuation: {
          continuations: [{ timedContinuationData: { continuation: 'C2', timeoutMs: 30000 } }],
          actions: [],
        } } });
      },
    });
    try {
      reader.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(polls).toHaveLength(1);
      reader.setBotActive(true);
      await vi.advanceTimersByTimeAsync(499);
      expect(polls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(polls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(15000);
      expect(polls).toHaveLength(17);
      await vi.advanceTimersByTimeAsync(2499);
      expect(polls).toHaveLength(17);
      reader.setBotActive(false);
      await vi.advanceTimersByTimeAsync(30000);
      expect(polls).toHaveLength(18);
    } finally {
      await reader.stop();
      vi.useRealTimers();
    }
  });

  it('backs off repeated poll failures even when each bootstrap succeeds', async () => {
    vi.useFakeTimers();
    const polls = vi.fn();
    const reader = new InnerTubeChatReader({
      videoId: 'vid123', logger, onMessage: vi.fn(),
      fetchImpl: async (_url, init) => {
        if (init?.method !== 'POST') return new Response(bootstrapHtml);
        polls();
        return new Response(null, { status: 503 });
      },
    });
    try {
      reader.start();
      await vi.advanceTimersByTimeAsync(3000);
      expect(polls).toHaveBeenCalledTimes(2);
      reader.setBotActive(true);
      await vi.advanceTimersByTimeAsync(5999);
      expect(polls).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(polls).toHaveBeenCalledTimes(3);
      expect(reader.getState()).toBe('degraded');
    } finally {
      await reader.stop();
      vi.useRealTimers();
    }
  });

  it('filters initial backlog, deduplicates IDs, and stops cleanly when continuation ends', async () => {
    const startMs = 1_766_268_000_000;
    const poll1 = {
      continuationContents: {
        liveChatContinuation: {
          continuations: [{ timedContinuationData: { continuation: 'C2', timeoutMs: 10 } }],
          actions: [
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'old-msg',
                    timestampUsec: String((startMs - 10_000) * 1000),
                    authorExternalChannelId: 'UC_OLD',
                    authorName: { simpleText: 'Old' },
                    message: { runs: [{ text: '!gamble 100' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'fresh-1',
                    timestampUsec: String((startMs + 1000) * 1000),
                    authorExternalChannelId: 'UC_NEW',
                    authorName: { simpleText: 'New' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
          ],
        },
      },
    };

    const poll2 = {
      continuationContents: {
        liveChatContinuation: {
          continuations: [],
          actions: [
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'fresh-1',
                    timestampUsec: String((startMs + 2000) * 1000),
                    authorExternalChannelId: 'UC_NEW',
                    authorName: { simpleText: 'New' },
                    message: { runs: [{ text: '!points' }] },
                  },
                },
              },
            },
            {
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'fresh-2',
                    timestampUsec: String((startMs + 3000) * 1000),
                    authorExternalChannelId: 'UC_NEW',
                    authorName: { simpleText: 'New' },
                    message: { runs: [{ text: '!slots 10' }] },
                  },
                },
              },
            },
          ],
        },
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(bootstrapHtml, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(poll1), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(poll2), { status: 200 }));

    const received: YouTubeInnerTubeMessage[] = [];
    const states: string[] = [];

    let resolveEnded!: () => void;
    const endedPromise = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });

    const reader = new InnerTubeChatReader({
      videoId: 'vid123',
      logger,
      now: () => startMs,
      ignoreBeforeMs: startMs,
      minPollIntervalMs: 1,
      fetchImpl: fetchMock,
      onMessage: (m) => received.push(m),
      onStateChange: (state) => {
        states.push(state);
        if (state === 'ended') resolveEnded();
      },
    });

    reader.start();
    await endedPromise;
    await reader.stop();

    expect(received.map((m) => m.id)).toEqual(['fresh-1', 'fresh-2']);
    expect(states).toContain('connected');
    expect(states).toContain('ended');
  });
});
