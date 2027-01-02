import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BroadcastTemplateSchema,
  DEFAULT_SETTINGS,
  StreamerSchema,
} from '../src/core/config/schema.js';
import { YouTubeAuthStore } from '../src/core/youtube/auth-store.js';
import { YouTubeBroadcastStore } from '../src/core/youtube/broadcast-store.js';
import { buildBroadcastMetadata, patchTimestamps } from '../src/core/youtube/metadata-builder.js';
import { YouTubeAuthService } from '../src/core/youtube/service.js';
import { timestampEntry, timestampLines } from '../src/core/youtube/timestamps.js';

const logger = pino({ level: 'silent' });
const alice = StreamerSchema.parse({ id: 'alice', name: 'Alice', tiktok: '@alice' });
const bob = StreamerSchema.parse({ id: 'bob', name: 'Bob', tiktok: 'bob' });
const start = Date.parse('2026-12-10T18:00:00Z');
const template = BroadcastTemplateSchema.parse({
  description_modules: [
    { id: 'intro', label: 'Intro', content: 'Intro' },
    { id: 'times', label: 'Zeitstempel', kind: 'timestamps', content: '' },
    { id: 'links', label: 'Links', content: 'Links' },
  ],
});

describe('broadcast timestamps', () => {
  it('distinguishes delayed entry from sources already on air at live transition', () => {
    const a = timestampEntry(alice, start - 3000);
    const b = timestampEntry(bob, start + 3723000);
    expect(timestampLines([a, b], start)).toEqual(['00:00 Alice (@alice)', '1:02:03 Bob (@bob)']);
    expect(timestampLines([b], start)).toEqual(['00:00 Streamstart', '1:02:03 Bob (@bob)']);
    expect(timestampLines([a, b], b.at)).toEqual(['00:00 Bob (@bob)']);
    expect(timestampLines([a], NaN)).toEqual([]);
  });

  it('preserves following blocks and never clips a timestamp or adds an empty heading', () => {
    const lines = Array.from({ length: 600 }, (_, i) => '00:01 Kapitel ' + i);
    const render = (timestampLines: string[]) =>
      buildBroadcastMetadata(template, { streamer: alice, timestampLines }).description;
    expect(render([])).toBe('Intro\n\nLinks');
    const text = render(lines);
    expect(text.length).toBeLessThanOrEqual(5000);
    expect(text).toBe(patchTimestamps('Intro\n\nLinks', template, lines));
    expect(text).toBe(patchTimestamps(text, template, lines));
    expect(text.endsWith('\n\nLinks')).toBe(true);
    const kept = text.split('\n\n')[1]!.split('\n').slice(1);
    expect(kept).toEqual(lines.slice(0, kept.length));
    expect(kept.length).toBeGreaterThan(100);
    expect(patchTimestamps('x'.repeat(4999), template, lines)).toBe('x'.repeat(4999));
  });

  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setup() {
    vi.useFakeTimers({ now: start });
    const dir = mkdtempSync(join(tmpdir(), 'relay-timestamps-'));
    const store = new YouTubeAuthStore(join(dir, 'auth.json'), logger);
    store.write({
      version: 1,
      account: { channel_id: 'ch', channel_title: 'Channel' },
      tokens: {
        access_token: 'access',
        refresh_token: 'refresh',
        token_type: 'Bearer',
        expiry_date: start + 86400000,
        scope: 'https://www.googleapis.com/auth/youtube',
      },
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const settings = structuredClone(DEFAULT_SETTINGS.youtube);
    settings.auto_mode = 'all';
    settings.auto_transition = true;
    settings.auto_start = true;
    settings.auto_stop = false;
    settings.broadcast_template = structuredClone(template);
    const live = {
      id: 'bc1',
      status: { lifeCycleStatus: 'live' },
      contentDetails: { boundStreamId: 'ingest' },
      snippet: {
        actualStartTime: new Date(start).toISOString(),
        scheduledStartTime: new Date(start - 600000).toISOString(),
        description: 'Studio Intro\n\nLinks',
        title: 'Studio',
      },
    };
    const writes: Array<{ id: string; snippet: { description: string; title?: string } }> = [];
    let fail = false;
    const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      if (String(input).includes('/liveStreams')) {
        return Response.json({
          items: [{ id: 'ingest', cdn: { ingestionInfo: { streamName: 'key' } } }],
        });
      }
      if (init?.method === 'PUT') {
        if (fail) throw new Error('test outage');
        const body = JSON.parse(String(init.body));
        writes.push(body);
        Object.assign(live.snippet, body.snippet);
        return Response.json(live);
      }
      return Response.json({ items: [live] });
    });
    vi.stubGlobal('fetch', fetch);
    function open() {
      const broadcasts = new YouTubeBroadcastStore(join(dir, 'broadcasts.json'), logger);
      const service = new YouTubeAuthService({
        config: { clientId: 'id', clientSecret: 'secret', redirectUri: 'http://localhost/cb' },
        store,
        broadcasts,
        logger,
        automation: () => settings,
      });
      return { broadcasts, service };
    }
    const current = open();
    cleanups.push(async () => {
      current.service.dispose();
      await current.broadcasts.flush();
      rmSync(dir, { recursive: true, force: true });
    });
    return {
      current,
      settings,
      live,
      writes,
      fetch,
      setFailure: (v: boolean) => {
        fail = v;
      },
      async restart() {
        current.service.dispose();
        await current.broadcasts.flush();
        Object.assign(current, open());
      },
    };
  }

  it('keeps A → B → A during cooldown, ignores reconnects, and patches fresh Studio text once', async () => {
    const {
      current: { service, broadcasts },
      live,
      writes,
      fetch,
    } = setup();
    service.onSourceOutput('key', alice);
    await service.onStreamStarted('key', { streamer: alice });
    await vi.advanceTimersByTimeAsync(8000);
    service.onSourceOutput('key', bob);
    await vi.advanceTimersByTimeAsync(15000);
    service.onSourceOutput('key', alice);
    service.onSourceOutput('key', null);
    service.onSourceOutput('key', alice);
    live.snippet.description = 'Handschriftlich\n\nLinks';
    await vi.advanceTimersByTimeAsync(96999);
    expect(writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toEqual([
      {
        id: 'bc1',
        snippet: {
          description:
            'Handschriftlich\n\nZeitstempel\n00:00 Alice (@alice)\n00:08 Bob (@bob)\n00:23 Alice (@alice)\n\nLinks',
          scheduledStartTime: live.snippet.scheduledStartTime,
        },
      },
    ]);
    expect(broadcasts.ids().size).toBe(0);
    const count = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(240000);
    expect(fetch).toHaveBeenCalledTimes(count);
  });

  it('retains the timeline during manual and automatic metadata sync and a final flush', async () => {
    const {
      current: { service },
      live,
      writes,
    } = setup();
    await service.onStreamStarted('key', { streamer: alice });
    service.onSourceOutput('key', alice);
    await vi.advanceTimersByTimeAsync(30000);
    await service.onStreamerChanged('key', { streamer: bob });
    expect(live.snippet.description).toContain('00:00 Alice');
    expect(live.snippet.description).not.toContain('Bob');
    service.onSourceOutput('key', bob);
    await service.syncCurrentMetadataNow('key', { streamer: bob });
    expect(live.snippet.description).toContain('00:30 Bob');
    await vi.advanceTimersByTimeAsync(20000);
    service.onSourceOutput('key', alice);
    await service.onStreamStopped('key');
    expect(live.snippet.description).toContain('00:50 Alice');
    expect(writes).toHaveLength(3);
  });

  it('resumes unpublished entries after restart and separates IDs on a reused key', async () => {
    const { current, restart, live } = setup();
    await current.service.onStreamStarted('key', { streamer: alice });
    current.service.onSourceOutput('key', alice);
    await vi.advanceTimersByTimeAsync(45000);
    await restart();
    current.service.onSourceOutput('key', alice);
    await current.service.onStreamStarted('key', { streamer: alice });
    current.service.onSourceOutput('key', bob);
    await vi.advanceTimersByTimeAsync(120000);
    expect(live.snippet.description).toContain('00:00 Alice (@alice)\n00:45 Bob (@bob)');
    live.id = 'bc2';
    live.snippet.description = 'Neu';
    live.snippet.actualStartTime = new Date().toISOString();
    await current.service.onStreamStarted('key', { streamer: bob });
    await vi.advanceTimersByTimeAsync(120000);
    expect(live.snippet.description).toBe('Neu\n\nZeitstempel\n00:00 Bob (@bob)');
  });

  it('waits for live and uses the actual YouTube start after an intro', async () => {
    const {
      current: { service },
      live,
      writes,
    } = setup();
    live.status.lifeCycleStatus = 'testing';
    live.snippet.actualStartTime = '';
    await service.onStreamStarted('key', { streamer: alice });
    await vi.advanceTimersByTimeAsync(45000);
    service.onSourceOutput('key', alice);
    await vi.advanceTimersByTimeAsync(120000);
    expect(writes).toHaveLength(0);
    live.status.lifeCycleStatus = 'live';
    live.snippet.actualStartTime = new Date(start + 15000).toISOString();
    await vi.advanceTimersByTimeAsync(120000);
    expect(live.snippet.description).toContain('00:00 Streamstart\n00:30 Alice');
  });

  it('applies the existing cooldown to further switches and publishes after the last switch', async () => {
    const {
      current: { service },
      live,
      writes,
    } = setup();
    service.onSourceOutput('key', alice);
    await service.onStreamStarted('key', { streamer: alice });
    await vi.advanceTimersByTimeAsync(120000);
    await vi.advanceTimersByTimeAsync(10000);
    await service.onStreamerChanged('key', { streamer: bob });
    service.onSourceOutput('key', bob);
    await vi.advanceTimersByTimeAsync(10000);
    await service.onStreamerChanged('key', { streamer: alice });
    service.onSourceOutput('key', alice);
    await vi.advanceTimersByTimeAsync(99999);
    expect(writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toHaveLength(2);
    expect(live.snippet.description).toContain('02:10 Bob (@bob)\n02:20 Alice (@alice)');
  });

  it('enables during a stream and honors metadata and ownership restrictions on pending writes', async () => {
    const {
      current: { service },
      settings,
      fetch,
      writes,
    } = setup();
    const block = settings.broadcast_template.description_modules[1]!;
    block.enabled = false;
    await service.onStreamStarted('key', { streamer: alice });
    const count = fetch.mock.calls.length;
    service.onSourceOutput('key', alice);
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetch).toHaveBeenCalledTimes(count);
    block.enabled = true;
    service.refreshTimestampSettings();
    settings.metadata_update_mode = 'off';
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetch).toHaveBeenCalledTimes(count);
    settings.metadata_update_mode = 'on_streamer_change';
    service.refreshTimestampSettings();
    settings.auto_mode = 'relay_only';
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetch).toHaveBeenCalledTimes(count);
    settings.auto_mode = 'all';
    service.refreshTimestampSettings();
    await vi.advanceTimersByTimeAsync(120000);
    expect(writes).toHaveLength(1);
  });

  it('does not append a new source to a stopped session while awaiting a new broadcast', async () => {
    const {
      current: { service, broadcasts },
      live,
    } = setup();
    await service.onStreamStarted('key', { streamer: alice });
    service.onSourceOutput('key', alice);
    await service.onStreamStopped('key');
    live.id = 'bc2';
    live.snippet.description = '';
    service.onSourceOutput('key', bob);
    await service.onStreamStarted('key', { streamer: bob });
    expect(broadcasts.timeline('bc1').map((entry) => entry.id)).toEqual(['alice']);
    expect(broadcasts.timeline('bc2').map((entry) => entry.id)).toEqual(['bob']);
  });

  it('retries failures without another switch and honors quota and disablement', async () => {
    const {
      current: { service },
      settings,
      setFailure,
      writes,
      fetch,
    } = setup();
    await service.onStreamStarted('key', { streamer: alice });
    service.onSourceOutput('key', alice);
    setFailure(true);
    await vi.advanceTimersByTimeAsync(120000);
    expect(writes).toHaveLength(0);
    setFailure(false);
    await vi.advanceTimersByTimeAsync(120000);
    expect(writes).toHaveLength(1);
    settings.metadata_daily_credit_limit = 50;
    service.onSourceOutput('key', bob);
    const count = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120000);
    settings.metadata_daily_credit_limit = 0;
    settings.broadcast_template.description_modules[1]!.enabled = false;
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetch).toHaveBeenCalledTimes(count);
    service.onSourceOutput('key', alice);
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetch).toHaveBeenCalledTimes(count);
  });
});
