import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  NightbotApiError,
  NightbotAuthStore,
  NightbotClient,
} from '../src/core/chatbot/nightbot.js';
import type { ChatbotNightbotConfig } from '../src/core/chatbot/types.js';

const logger = pino({ level: 'silent' });

function makeConfig(overrides: Partial<ChatbotNightbotConfig> = {}): ChatbotNightbotConfig {
  return {
    clientId: 'nb-client-id',
    clientSecret: 'nb-client-secret',
    redirectUri: '',
    chatId: '',
    ...overrides,
  };
}

describe('NightbotAuthStore', () => {
  it('persists tokens with mode 0600 and ignores corrupt JSON', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-nightbot-store-'));
    const file = join(dir, 'nightbot-auth.json');
    const store = new NightbotAuthStore(file, logger);
    expect(store.read()).toBeNull();

    store.write({
      version: 1,
      source: 'oauth',
      account: {
        id: 'nb-1',
        name: 'streamer',
        display_name: 'Streamer',
        provider: 'youtube',
        provider_id: 'UC_TEST',
      },
      tokens: {
        access_token: 'acc-1',
        refresh_token: 'ref-1',
        scope: 'channel_send',
        token_type: 'Bearer',
        expiry_date: 2_000_000,
      },
      connected_at: '2026-12-21T00:00:00.000Z',
      updated_at: '2026-12-21T00:00:00.000Z',
    });

    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(store.read()?.account.display_name).toBe('Streamer');
    expect(store.clear()).toBe(true);
    expect(store.read()).toBeNull();

    writeFileSync(file, '{bad-json');
    expect(store.read()).toBeNull();
  });
});

describe('NightbotClient', () => {
  it('completes OAuth2 flow, refreshes expiring tokens, and sends chat messages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-nightbot-client-'));
    const store = new NightbotAuthStore(join(dir, 'nightbot-auth.json'), logger);
    let clockMs = 1_700_000_000_000;

    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Token exchange
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'acc-initial',
            refresh_token: 'ref-initial',
            expires_in: 100,
            scope: 'channel_send',
            token_type: 'Bearer',
          }),
          { status: 200 },
        ),
      )
      // 2. /1/me profile lookup
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: {
              _id: 'u-1',
              name: 'mychannel',
              displayName: 'MyChannel',
              provider: 'youtube',
              providerId: 'UC_MY',
            },
          }),
          { status: 200 },
        ),
      )
      // 3. sendMessage with initial token -> ok
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 200 }), { status: 200 }))
      // 4. refresh token after clock advances past expiry
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'acc-refreshed',
            refresh_token: 'ref-2',
            expires_in: 3600,
            scope: 'channel_send',
          }),
          { status: 200 },
        ),
      )
      // 5. sendMessage with refreshed token + chatId
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 200 }), { status: 200 }));

    const client = new NightbotClient({
      store,
      logger,
      getConfig: () => makeConfig(),
      now: () => clockMs,
      fetchImpl: fetchMock,
    });

    const { url } = client.beginOAuth('https://relay.example.com/api/chatbot/nightbot/oauth/callback');
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://api.nightbot.tv/oauth2/authorize');
    expect(parsed.searchParams.get('scope')).toBe('channel_send');
    const state = parsed.searchParams.get('state')!;
    expect(state).toBeTruthy();

    // Invalid state rejected
    expect(await client.completeOAuth({ code: 'abc', state: 'wrong' })).toEqual({
      ok: false,
      reason: 'state_invalid',
    });

    // Valid callback completes OAuth
    expect(await client.completeOAuth({ code: 'auth-code-1', state })).toEqual({ ok: true });
    // Single-use state cannot be replayed
    expect(await client.completeOAuth({ code: 'auth-code-1', state })).toEqual({
      ok: false,
      reason: 'state_invalid',
    });

    expect(client.status()).toMatchObject({
      oauth_configured: true,
      connected: true,
      source: 'oauth',
      account: { display_name: 'MyChannel', provider: 'youtube' },
      needs_reconnect: false,
    });

    await client.sendMessage('Hallo Chat!');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://api.nightbot.tv/1/channel/send',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ authorization: 'Bearer acc-initial' }),
        body: JSON.stringify({ message: 'Hallo Chat!' }),
      }),
    );

    // Advance clock near expiry -> triggers automatic refresh
    clockMs += 90_000;
    await client.sendMessage('Zweite Nachricht', 'yt-chat-42');
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      'https://api.nightbot.tv/1/channel/send',
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer acc-refreshed' }),
        body: JSON.stringify({ message: 'Zweite Nachricht', chatId: 'yt-chat-42' }),
      }),
    );
  });

  it('validates manual tokens against /1/me and surfaces Nightbot rate limits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-nightbot-manual-'));
    const store = new NightbotAuthStore(join(dir, 'nightbot-auth.json'), logger);

    const fetchMock = vi
      .fn<typeof fetch>()
      // Missing channel_send scope -> rejected
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization: { scopes: ['channel'] },
            user: { name: 'bot' },
          }),
          { status: 200 },
        ),
      )
      // Valid manual token
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authorization: { scopes: ['channel', 'channel_send'] },
            user: { _id: 'u-2', name: 'relaybot', displayName: 'RelayBot', provider: 'youtube' },
          }),
          { status: 200 },
        ),
      )
      // 429 rate limit
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 429, message: 'Too many requests' }), {
          status: 429,
          headers: { 'retry-after': '7' },
        }),
      );

    const client = new NightbotClient({
      store,
      logger,
      getConfig: () => makeConfig({ clientId: '', clientSecret: '' }),
      fetchImpl: fetchMock,
    });

    await expect(client.setManualToken('bad-scope-token')).rejects.toThrow('channel_send');
    expect(client.status().connected).toBe(false);

    const status = await client.setManualToken('Bearer good-token');
    expect(status).toMatchObject({
      connected: true,
      source: 'manual',
      account: { display_name: 'RelayBot' },
    });

    await expect(client.sendMessage('Test')).rejects.toMatchObject({
      name: 'NightbotApiError',
      statusCode: 429,
      retryAfterMs: 7000,
    } satisfies Partial<NightbotApiError>);
  });
});
