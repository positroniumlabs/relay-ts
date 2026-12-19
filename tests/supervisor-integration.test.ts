import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/core/config/loader.js';
import { PlaylistSchema, StreamerSchema } from '../src/core/config/schema.js';
import { OnlineMonitor } from '../src/core/online/monitor.js';
import { EventBus } from '../src/core/events.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { Supervisor } from '../src/core/supervisor/supervisor.js';
import { StreamerOfflineError } from '../src/utils/errors.js';

const logger = pino({ level: 'silent' });

let nextPortCursor = 18000 + ((process.pid * 40) % 8000);

function tryListen(port: number): Promise<ReturnType<typeof createServer> | null> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', () => resolve(null));
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

async function getFreePort(): Promise<number> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const base = nextPortCursor;
    nextPortCursor = nextPortCursor >= 29990 ? 18000 : nextPortCursor + 2;
    const s1 = await tryListen(base);
    if (!s1) continue;
    const s2 = await tryListen(base + 1);
    if (!s2) {
      await new Promise<void>((r) => s1.close(() => r()));
      continue;
    }
    await new Promise<void>((r) => s2.close(() => r()));
    await new Promise<void>((r) => s1.close(() => r()));
    return base;
  }
  throw new Error('Could not find free contiguous port pair for Supervisor integration test');
}

function fakeScripts(dir: string): { ffmpeg: string; ytdlp: string } {
  const ffmpeg = join(dir, 'fake-ffmpeg.mjs');
  const ytdlp = join(dir, 'fake-ytdlp.mjs');
  writeFileSync(
    ffmpeg,
    `#!/usr/bin/env node
import net from 'node:net';
const args = process.argv.slice(2);
if (args.includes('-version')) { console.log('ffmpeg version fake'); process.exit(0); }
const tcp = args.find((arg) => String(arg).startsWith('tcp://'));
const rtmp = args.find((arg) => String(arg).includes('rtmp://'));
if (!tcp && !rtmp) process.exit(0);
const socket = tcp ? net.connect({ host: new URL(tcp).hostname, port: Number(new URL(tcp).port) }) : null;
socket?.on('error', () => {});
if (rtmp) process.stdin.resume();
let media = 0;
const chunk = Buffer.alloc(188 * 20, 0x47);
const progress = () => {
  media += 100000;
  console.log('out_time_us=' + media);
  console.log('bitrate=2000.0kbits/s');
  console.log('fps=25.0');
  console.log('speed=1.0x');
  console.log('progress=continue');
};
const timer = setInterval(() => {
  if (!rtmp && socket && socket.writable) socket.write(chunk);
  progress();
}, 200);
progress();
const stop = () => { clearInterval(timer); socket?.destroy(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
`,
  );
  writeFileSync(
    ytdlp,
    `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('2026.01.01'); process.exit(0); }
console.log(JSON.stringify({
  is_live: true,
  title: 'Integration Test',
  formats: [{ url: 'http://fake/stream.flv', vcodec: 'avc1', height: 720, tbr: 2000, format_id: 'fake' }]
}));
`,
  );
  chmodSync(ffmpeg, 0o755);
  chmodSync(ytdlp, 0o755);
  return { ffmpeg, ytdlp };
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('timeout waiting for condition');
}

let supervisor: Supervisor | null = null;
let temp: string | null = null;

afterEach(async () => {
  vi.unstubAllGlobals();
  if (supervisor) {
    await supervisor.shutdown().catch(() => undefined);
    supervisor = null;
  }
  if (temp) {
    rmSync(temp, { recursive: true, force: true });
    temp = null;
  }
});

describe('Supervisor integration', () => {
  it(
    'bridges a source exit with the pause screen and reconnects',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          PAUSE_GRACE_SECONDS: '0',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      const started = await supervisor.start('alpha');
      expect(started.state).toBe('live');

      const manual = await supervisor.showScreen('pause');
      expect(manual).toMatchObject({ state: 'paused', manual_screen: 'pause' });
      expect(manual.sink.running).toBe(true);
      expect(manual.source.connected).toBe(false);
      const hidden = await supervisor.hideScreen();
      expect(hidden.manual_screen).toBeNull();
      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return status.state === 'live' && status.source.connected;
      }, 4000);

      const sourcePid = supervisor.buildStatus().source.pid;
      expect(sourcePid).toBeTruthy();
      process.kill(sourcePid!, 'SIGTERM');

      await waitFor(() => supervisor!.buildStatus().state === 'paused', 4000);
      expect(supervisor.buildStatus().sink.running).toBe(true);

      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return status.state === 'live' && status.source.connected;
      }, 8000);
      expect(supervisor.buildStatus().source.connected).toBe(true);

      // A stalled manual poll must not prevent a live operator from stopping.
      let finishPoll!: () => void;
      const stalled = new Promise<void>((resolve) => { finishPoll = resolve; });
      const poll = vi.spyOn(OnlineMonitor.prototype, 'checkNow').mockReturnValue(stalled);
      const checking = supervisor.checkOnlineNow();
      try {
        await waitFor(() => poll.mock.calls.length > 0);
        const stopping = supervisor.stop();
        await waitFor(() => supervisor!.buildStatus().state === 'idle', 3000);
        await stopping;
      } finally {
        finishPoll();
        poll.mockRestore();
        await checking;
      }
    },
    20_000,
  );

  it(
    'primes the delay buffer before starting the sink',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'true',
          RELAY_DELAY_SECONDS: '1',
          AUTO_REFRESH: 'false',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      const started = await supervisor.start('alpha');
      expect(started.state).toBe('live');
      expect(started.sink.running).toBe(false);

      await waitFor(() => supervisor!.buildStatus().sink.running, 5000);
      expect(supervisor.buildStatus().source.connected).toBe(true);
    },
    20_000,
  );

  it(
    'plays manual screens without an active streamer',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          STARTUP_ENABLED: 'true',
          STARTUP_DURATION_SECONDS: '1',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      expect(supervisor.buildStatus().state).toBe('idle');

      const startup = await supervisor.showScreen('startup');
      expect(startup).toMatchObject({
        state: 'paused',
        manual_screen: 'startup',
        active_streamer_id: null,
      });
      expect(startup.sink.running).toBe(true);

      const paused = await supervisor.showScreen('pause');
      expect(paused).toMatchObject({ state: 'paused', manual_screen: 'pause' });
      expect(paused.sink.running).toBe(true);

      const hidden = await supervisor.hideScreen();
      expect(hidden).toMatchObject({ state: 'idle', manual_screen: null });
      expect(hidden.sink.running).toBe(false);
    },
    20_000,
  );

  it(
    'shows the startup screen before the source goes live',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          STARTUP_ENABLED: 'true',
          STARTUP_DURATION_SECONDS: '1',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      const started = await supervisor.start('alpha');
      expect(started.state).toBe('starting');
      expect(started.sink.running).toBe(true);
      expect(started.source.connected).toBe(false);

      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return status.state === 'live' && status.source.connected;
      }, 6000);
    },
    20_000,
  );

  it(
    'keeps the pause screen when auto-reconnect is disabled',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          AUTO_RECONNECT: 'false',
          PAUSE_GRACE_SECONDS: '0',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      expect((await supervisor.start('alpha')).state).toBe('live');

      const sourcePid = supervisor.buildStatus().source.pid;
      expect(sourcePid).toBeTruthy();
      process.kill(sourcePid!, 'SIGTERM');

      await waitFor(() => supervisor!.buildStatus().state === 'paused', 4000);
      await waitFor(() => supervisor!.buildStatus().source.pid === null, 4000);
      expect(supervisor.buildStatus().sink.running).toBe(true);

      // No reconnect timer may take over while auto-reconnect is disabled.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const status = supervisor.buildStatus();
      expect(status.state).toBe('paused');
      expect(status.source.pid).toBeNull();
      expect(status.source.reconnects).toBe(1);
    },
    20_000,
  );

  it(
    'advances the playlist when the current entry goes offline',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          PAUSE_GRACE_SECONDS: '0',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
            StreamerSchema.parse({
              id: 'beta',
              name: 'Beta',
              tiktok: 'beta',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [
            PlaylistSchema.parse({
              id: 'mix',
              name: 'Mix',
              channels: ['alpha', 'beta'],
              auto_advance: true,
              advance_delay_seconds: 0,
              youtube_key: 'playlist-key',
            }),
          ],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      const calls = new Map<string, number>();
      const resolver = {
        resolve: async (streamer: { id: string }) => {
          const count = (calls.get(streamer.id) ?? 0) + 1;
          calls.set(streamer.id, count);
          if (streamer.id === 'alpha' && count > 1) {
            throw new StreamerOfflineError('@alpha ist aktuell nicht live');
          }
          return {
            url: 'http://fake/stream.flv',
            vcodec: 'avc1',
            height: 720,
            formatId: 'fake',
            isH264: true,
            title: 'Integration Test',
            resolvedAt: new Date(),
          };
        },
      };
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
        resolver,
      });
      await supervisor.init();
      const started = await supervisor.playPlaylist('mix');
      expect(started).toMatchObject({ state: 'live', active_streamer_id: 'alpha' });
      expect(started.active_playlist?.index).toBe(0);

      const sourcePid = supervisor.buildStatus().source.pid;
      expect(sourcePid).toBeTruthy();
      process.kill(sourcePid!, 'SIGTERM');

      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return (
          status.state === 'live' &&
          status.active_streamer_id === 'beta' &&
          status.active_playlist?.index === 1
        );
      }, 12_000);
      expect(supervisor.buildStatus().sink.running).toBe(true);
    },
    25_000,
  );
  it(
    'returns to the previous streamer when a preferred takeover ends',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          ONLINE_CHECK_ENABLED: 'true',
          ONLINE_SOURCE_URL: 'https://online.test/overview',
          ONLINE_AUTO_SWITCH_PREFERRED: 'true',
          ONLINE_CHECK_INTERVAL_SECONDS: '3600',
          PAUSE_GRACE_SECONDS: '0',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
            StreamerSchema.parse({
              id: 'beta',
              name: 'Beta',
              tiktok: 'beta',
              youtube_key: 'test-key',
              preferred: true,
            }),
          ],
          playlists: [
            PlaylistSchema.parse({
              id: 'mix',
              name: 'Mix',
              channels: ['alpha'],
              auto_advance: true,
              advance_delay_seconds: 0,
              youtube_key: 'test-key',
            }),
          ],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      let betaLive = false;
      let betaEnded = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              streamers: [{ username: 'beta', is_live: betaLive }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        ),
      );
      const resolver = {
        resolve: async (streamer: { id: string }) => {
          if (streamer.id === 'beta' && betaEnded) {
            throw new StreamerOfflineError('@beta ist aktuell nicht live');
          }
          return {
            url: 'http://fake/stream.flv',
            vcodec: 'avc1',
            height: 720,
            formatId: 'fake',
            isH264: true,
            title: 'Integration Test',
            resolvedAt: new Date(),
          };
        },
      };
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
        resolver,
      });
      await supervisor.init();
      const initial = await supervisor.playPlaylist('mix');
      expect(initial).toMatchObject({
        state: 'live',
        active_streamer_id: 'alpha',
        active_playlist: { id: 'mix', index: 0 },
      });

      betaLive = true;
      await supervisor.checkOnlineNow();
      await waitFor(
        () => supervisor!.buildStatus().active_streamer_id === 'beta',
        6000,
      );

      betaEnded = true;
      const sourcePid = supervisor.buildStatus().source.pid;
      expect(sourcePid).toBeTruthy();
      process.kill(sourcePid!, 'SIGTERM');

      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return status.state === 'live' && status.active_streamer_id === 'alpha';
      }, 15_000);
      const returned = supervisor.buildStatus();
      expect(returned.sink.running).toBe(true);
      expect(returned.active_playlist).toMatchObject({ id: 'mix', index: 0 });
    },
    30_000,
  );

  it(
    'updates the video overlay layer without restarting the sink',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      await supervisor.start('alpha');
      await waitFor(() => supervisor!.buildStatus().sink.running, 5000);
      const before = supervisor.buildStatus().sink.restarts;

      const updatedLayers = settingsService.get().overlays.layers.map((layer) =>
        layer.kind === 'video'
          ? { ...layer, x: 10, y: 15, width: 60, height: 60 }
          : layer,
      );
      const { previous, next } = settingsService.update({
        overlays: {
          layers: updatedLayers,
        },
      });
      await supervisor.applySettings(next, previous);

      const videoLayer = settingsService.get().overlays.layers.find((l) => l.kind === 'video');
      expect(videoLayer).toMatchObject({ x: 10, y: 15, width: 60, height: 60 });
      expect(supervisor.buildStatus().sink.restarts).toBe(before);
      expect(supervisor.buildStatus().sink.running).toBe(true);
    },
    20_000,
  );

  it(
    'refreshes the running source without ending the session',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        config.settings,
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      await supervisor.start('alpha');
      await waitFor(() => supervisor!.buildStatus().sink.running, 5000);
      const before = supervisor.buildStatus().source.pid;

      const status = await supervisor.refreshNow();
      expect(status.state).toBe('live');
      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return status.source.pid !== before && status.source.connected;
      }, 5000);
    },
    20_000,
  );

  it(
    'keeps chat alive and preserves messages across desktop pause and resume',
    async () => {
      temp = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
      const bin = fakeScripts(temp);
      const relayPort = await getFreePort();
      const config = loadConfig({
        cwd: temp,
        env: {
          RELAY_PORT: String(relayPort),
          FFMPEG_BIN: bin.ffmpeg,
          YTDLP_BIN: bin.ytdlp,
          DELAY_BUFFER_ENABLED: 'false',
          AUTO_REFRESH: 'false',
          PAUSE_GRACE_SECONDS: '0',
          MIN_BITRATE: '0',
          SOURCE_MIN_RATE_PERCENT: '0',
          AUTO_START: 'false',
          LOG_LEVEL: 'silent',
        },
      });
      const store = new StreamerStore(
        config.paths.streamersFile,
        {
          streamers: [
            StreamerSchema.parse({
              id: 'alpha',
              name: 'Alpha',
              tiktok: 'alpha',
              youtube_key: 'test-key',
            }),
          ],
          playlists: [],
        },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        {
          ...config.settings,
          overlays: {
            ...config.settings.overlays,
            chat: { ...config.settings.overlays.chat, enabled: true },
          },
        },
        logger,
      );
      supervisor = new Supervisor({
        config,
        settingsService,
        store,
        logger,
        bus: new EventBus(),
        redact: (text) => text,
        registerSecret: () => undefined,
      });
      await supervisor.init();
      await supervisor.start('alpha');

      supervisor.addTestChatMessage('alice', 'Vor der Pause');
      expect(supervisor.recentChatMessages().map((m) => m.text)).toContain('Vor der Pause');

      const paused = await supervisor.showScreen('pause');
      expect(paused).toMatchObject({ state: 'paused', manual_screen: 'pause' });
      expect(supervisor.recentChatMessages().map((m) => m.text)).toContain('Vor der Pause');

      supervisor.addTestChatMessage('bob', 'Während Pause');
      expect(supervisor.recentChatMessages().map((m) => m.text)).toEqual([
        'Vor der Pause',
        'Während Pause',
      ]);

      await supervisor.hideScreen();
      await waitFor(() => {
        const status = supervisor!.buildStatus();
        return status.state === 'live' && status.source.connected;
      }, 4000);
      expect(supervisor.recentChatMessages().map((m) => m.text)).toEqual([
        'Vor der Pause',
        'Während Pause',
      ]);
    },
    20_000,
  );

});
