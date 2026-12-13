import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { ApiKeyStore } from '../src/api/api-key-store.js';
import { buildServer } from '../src/api/server.js';
import { AuthSessionStore } from '../src/api/session-store.js';
import {
  parseChatTimestampMs,
  parseTokTrackerChatlog,
} from '../src/core/chat-replay/parser.js';
import { ChatReplayService, upperBoundByTime } from '../src/core/chat-replay/replay-service.js';
import { ChatReplayStore, computeBindingShiftMs } from '../src/core/chat-replay/store.js';
import { loadConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS } from '../src/core/config/schema.js';
import { EventBus } from '../src/core/events.js';
import type { ChatMessage } from '../src/core/overlays/chat-service.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { StreamerStore } from '../src/core/store/streamer-store.js';
import type { Supervisor } from '../src/core/supervisor/supervisor.js';
import { LogRing } from '../src/utils/logger.js';
import { VERSION } from '../src/version.js';

const logger = pino({ level: 'silent' });

const TOKTRACKER_SAMPLE = [
  {
    id: 2852578,
    created_at: '2026-12-12T19:49:00',
    streamer_username: 'oliverlueckertonline.de',
    session_id: 4218,
    user_id: '7176165274566722566',
    username: 'klickvieh',
    nickname: 'uglyagure',
    avatar_url: 'https://p16-common-sign.tiktokcdn-eu.com/expired.webp',
    is_whale: 0,
    whale_tier: '',
    comment: 'Hey Oli, biste fit?',
  },
  {
    id: 2852542,
    created_at: '2026-12-12T19:47:59',
    streamer_username: 'oliverlueckertonline.de',
    session_id: 4218,
    user_id: '7269434366882628641',
    username: 'lachs_army',
    nickname: 'Lachs Leader',
    avatar_url: 'https://p16-common-sign.tiktokcdn-eu.com/expired2.webp',
    is_whale: 1,
    whale_tier: 'gold',
    comment: 'Guten Abend Oli ❤️',
  },
];

describe('TokTracker chatlog parser', () => {
  it('parses naive ISO timestamps deterministically as UTC and sorts/strips avatars', () => {
    const naiveMs = parseChatTimestampMs('2026-12-12T19:47:59');
    expect(naiveMs).toBe(Date.UTC(2026, 11, 12, 19, 47, 59));

    const parsed = parseTokTrackerChatlog(TOKTRACKER_SAMPLE);
    expect(parsed.streamer_username).toBe('oliverlueckertonline.de');
    expect(parsed.session_id).toBe(4218);
    expect(parsed.first_message_at).toBe('2026-12-12T19:47:59');
    expect(parsed.last_message_at).toBe('2026-12-12T19:49:00');
    expect(parsed.duration_seconds).toBe(61);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toMatchObject({
      id: '2852542',
      t_ms: 0,
      username: 'lachs_army',
      displayName: 'Lachs Leader',
      text: 'Guten Abend Oli ❤️',
      tier: 'gold',
      badges: ['whale'],
    });
    expect(parsed.entries[1]).toMatchObject({
      id: '2852578',
      t_ms: 61_000,
      username: 'klickvieh',
      displayName: 'uglyagure',
      text: 'Hey Oli, biste fit?',
    });
    expect('avatar_url' in parsed.entries[0]!).toBe(false);
  });

  it('rejects empty or invalid payloads cleanly', () => {
    expect(() => parseTokTrackerChatlog([])).toThrow();
    expect(() => parseTokTrackerChatlog({ foo: 'bar' })).toThrow();
  });
});

describe('ChatReplayStore & computeBindingShiftMs', () => {
  it('persists chatlogs per video, computes custom anchor shifts, and removes unused blobs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatlog-store-'));
    try {
      const store = new ChatReplayStore(dir, logger);
      const imported = store.importForMedia('vod-oli.mp4', TOKTRACKER_SAMPLE, {
        anchor_mode: 'custom',
        anchor_time: '2026-12-12T19:47:50',
        time_offset_seconds: 5,
      });

      expect(imported.binding.session_id).toBe(4218);
      expect(imported.binding.streamer_username).toBe('oliverlueckertonline.de');
      expect(imported.binding.message_count).toBe(2);
      expect(imported.sample_messages).toHaveLength(2);

      // first_message_at (19:47:59) - anchor_time (19:47:50) = 9s + offset 5s = 14s
      expect(computeBindingShiftMs(imported.binding)).toBe(14_000);

      const chatlogBlob = join(dir, 'chatlogs', `${imported.binding.chatlog_id}.json`);
      expect(existsSync(chatlogBlob)).toBe(true);

      // Reload from disk
      const reloaded = new ChatReplayStore(dir, logger);
      expect(reloaded.getBinding('vod-oli.mp4')?.session_id).toBe(4218);

      const updated = reloaded.updateBinding('vod-oli.mp4', {
        anchor_mode: 'first_message',
        time_offset_seconds: -3,
      });
      expect(computeBindingShiftMs(updated)).toBe(-3_000);

      expect(reloaded.removeBinding('vod-oli.mp4')).toBe(true);
      expect(existsSync(chatlogBlob)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ChatReplayService', () => {
  it('syncs messages with video position, DelayBuffer delay, live offsets, and seeks', () => {
    const parsed = parseTokTrackerChatlog([
      ...TOKTRACKER_SAMPLE,
      {
        id: 2852600,
        created_at: '2026-12-12T19:49:10',
        streamer_username: 'oliverlueckertonline.de',
        session_id: 4218,
        username: 'viewer3',
        comment: 'Dritte Nachricht',
      },
    ]);

    expect(upperBoundByTime(parsed.entries, 61_000)).toBe(2);

    let videoPosMs = 0;
    let delayMs = 0;
    let shiftMs = 0;
    const snapshots: ChatMessage[][] = [];

    const service = new ChatReplayService({
      entries: parsed.entries,
      getVideoPositionMs: () => videoPosMs,
      getDelayMs: () => delayMs,
      getShiftMs: () => shiftMs,
      onMessages: (msgs) => snapshots.push(msgs),
      logger,
      tickIntervalMs: 10_000,
    });

    // At t=0, first message (t_ms=0) is immediately visible
    service.start();
    expect(snapshots.at(-1)?.map((m) => m.id)).toEqual(['2852542']);

    // Seek forward to 75s -> all 3 messages visible
    videoPosMs = 75_000;
    service.refresh();
    expect(snapshots.at(-1)?.map((m) => m.id)).toEqual(['2852542', '2852578', '2852600']);

    // Add 10s DelayBuffer latency -> effective video position is 65s -> 2nd message visible, 3rd (71s) hidden again
    delayMs = 10_000;
    service.refresh();
    expect(snapshots.at(-1)?.map((m) => m.id)).toEqual(['2852542', '2852578']);

    // Adjust live offset to -10s (chat 10s earlier) -> targetMs=75s -> 3rd message appears immediately
    shiftMs = -10_000;
    service.refresh();
    expect(snapshots.at(-1)?.map((m) => m.id)).toEqual(['2852542', '2852578', '2852600']);

    // Backward seek to 10s -> 2nd & 3rd disappear cleanly
    delayMs = 0;
    shiftMs = 0;
    videoPosMs = 10_000;
    service.refresh();
    expect(snapshots.at(-1)?.map((m) => m.id)).toEqual(['2852542']);

    service.stop(true);
    expect(snapshots.at(-1)).toEqual([]);
  });
});

describe('Media Chatlog HTTP API', () => {
  it('imports JSON/multipart chatlogs, lists enriched /api/media, updates offset, and deletes on media cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-chatlog-api-'));
    try {
      const config = loadConfig({
        cwd: dir,
        env: { API_TOKEN: 'api-secret', LOG_LEVEL: 'silent' },
      });
      const mediaDir = join(config.paths.dataDir, 'media');
      mkdirSync(mediaDir, { recursive: true });
      writeFileSync(join(mediaDir, 'oli-replay.mp4'), Buffer.from('fake-mp4'));

      const store = new StreamerStore(
        config.paths.streamersFile,
        { streamers: [], playlists: [] },
        logger,
      );
      const settingsService = new SettingsService(
        config.paths.settingsFile,
        DEFAULT_SETTINGS,
        logger,
      );
      const chatReplayStore = new ChatReplayStore(config.paths.dataDir, logger);
      const supervisor = {
        listMediaChatlogs: () => chatReplayStore.listBindings(),
        getMediaChatlog: (filename: string) => {
          const binding = chatReplayStore.getBinding(filename);
          return {
            binding,
            sample_messages: binding ? chatReplayStore.sampleMessages(filename, 5) : [],
          };
        },
        importMediaChatlog: (
          filename: string,
          rawPayload: unknown,
          options?: Parameters<ChatReplayStore['importForMedia']>[2],
        ) => chatReplayStore.importForMedia(filename, rawPayload, options),
        updateMediaChatlog: (
          filename: string,
          patch: Parameters<ChatReplayStore['updateBinding']>[1],
        ) => ({
          binding: chatReplayStore.updateBinding(filename, patch),
          sample_messages: chatReplayStore.sampleMessages(filename, 5),
        }),
        deleteMediaChatlog: (filename: string) => chatReplayStore.removeBinding(filename),
      } as unknown as Supervisor;

      const app = await buildServer({
        config,
        logger,
        store,
        settingsService,
        supervisor,
        bus: new EventBus(),
        ring: new LogRing(),
        version: VERSION,
        authSessions: new AuthSessionStore(),
        apiKeys: new ApiKeyStore(),
      });
      await app.ready();

      try {
        const auth = { authorization: 'Bearer api-secret' };

        // Multipart import
        const boundary = '----relay-chatlog-boundary';
        const multipartBody = Buffer.concat([
          Buffer.from(`--${boundary}\r\n`),
          Buffer.from('Content-Disposition: form-data; name="time_offset_seconds"\r\n\r\n4\r\n'),
          Buffer.from(`--${boundary}\r\n`),
          Buffer.from(
            'Content-Disposition: form-data; name="file"; filename="toktracker_4218.json"\r\n',
          ),
          Buffer.from('Content-Type: application/json\r\n\r\n'),
          Buffer.from(JSON.stringify(TOKTRACKER_SAMPLE)),
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);

        const imported = await app.inject({
          method: 'POST',
          url: '/api/media/oli-replay.mp4/chatlog/import',
          headers: { ...auth, 'content-type': `multipart/form-data; boundary=${boundary}` },
          payload: multipartBody,
        });
        expect(imported.statusCode).toBe(201);
        expect(imported.json()).toMatchObject({
          binding: {
            filename: 'oli-replay.mp4',
            session_id: 4218,
            streamer_username: 'oliverlueckertonline.de',
            message_count: 2,
            time_offset_seconds: 4,
            enabled: true,
          },
        });

        // GET /api/media includes chatlog binding
        const mediaList = await app.inject({
          method: 'GET',
          url: '/api/media',
          headers: auth,
        });
        expect(mediaList.statusCode).toBe(200);
        const files = (mediaList.json() as { files: Array<{ filename: string; chatlog?: unknown }> })
          .files;
        expect(files[0]?.chatlog).toMatchObject({ session_id: 4218, message_count: 2 });

        // PATCH live offset
        const patched = await app.inject({
          method: 'PATCH',
          url: '/api/media/oli-replay.mp4/chatlog',
          headers: auth,
          payload: { time_offset_seconds: -2, enabled: false },
        });
        expect(patched.statusCode).toBe(200);
        expect(patched.json()).toMatchObject({
          binding: { time_offset_seconds: -2, enabled: false },
        });

        // DELETE video also cleans up linked chatlog
        const deleted = await app.inject({
          method: 'DELETE',
          url: '/api/media/oli-replay.mp4',
          headers: auth,
        });
        expect(deleted.statusCode).toBe(200);
        expect(chatReplayStore.getBinding('oli-replay.mp4')).toBeNull();
      } finally {
        await app.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
