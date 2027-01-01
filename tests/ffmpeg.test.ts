import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { LoadedConfig } from '../src/core/config/loader.js';
import { DEFAULT_SETTINGS, StreamerSchema } from '../src/core/config/schema.js';
import {
  buildAudioFilter,
  buildPauseCommand,
  buildPausePreviewArgs,
  buildSlateFilters,
  buildSinkCommand,
  buildSourceCommand,
  effectiveYoutubeRtmpUrl,
  youtubeUrls,
} from '../src/core/source/ffmpeg.js';
import {
  buildResolveArgs,
  extractProfileRoomStatus,
  fetchTikTokRoomPayload,
  parseApiLivePayload,
  TikTokResolver,
} from '../src/core/source/resolver.js';
import { TikTokRoomCache } from '../src/core/source/live-cache.js';
import { StreamerOfflineError } from '../src/utils/errors.js';
import { selectFormat } from '../src/core/source/tiktok.js';
import { secretRedactor } from '../src/utils/logger.js';
import { runCommand } from '../src/utils/process.js';

const media: LoadedConfig['media'] = {
  ffmpegBin: 'ffmpeg',
  ytdlpBin: 'yt-dlp',
  youtubeRtmpUrl: 'rtmp://a.rtmp.youtube.com/live2',
  youtubeBackup: false,
  tiktokSessionId: '',
  tiktokTargetIdc: '',
  ytdlpTimeoutSeconds: 45,
  relayHost: '127.0.0.1',
  relayPort: 12345,
  ffmpegLogLevel: 'warning',
  overlayFont: '',
  pauseOnOffline: true,
  sourceUserAgent: 'TestAgent',
};
const relay = { host: '127.0.0.1', port: 12345 };
const streamer = StreamerSchema.parse({
  id: 'alpha',
  name: 'Alpha',
  tiktok: '@alpha',
});
const stream = {
  url: 'https://cdn.example/stream.flv',
  vcodec: 'avc1.64001f',
  height: 720,
  formatId: 'h264',
  isH264: true,
  title: 'Live',
  resolvedAt: new Date(),
};

describe('ffmpeg command builders', () => {
  it('copies H.264 sources into MPEG-TS and writes to the ingest port', () => {
    const args = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream,
      relay,
    });
    expect(args[0]).toBe('-hide_banner');
    expect(args).not.toContain('ffmpeg');
    const line = args.join(' ');
    expect(line).toContain('-c:v copy');
    expect(line).toContain('-readrate 1.0 -readrate_catchup 1.04');
    expect(line).toContain('tcp://127.0.0.1:12345?tcp_nodelay=1');
    expect(line).toContain('Referer: https://www.tiktok.com/');
  });

  it('reads local playlist videos in real time with catchup without HTTP reconnect flags', () => {
    const args = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream: { ...stream, url: '/app/data/media/intro.mp4' },
      relay,
    });
    const line = args.join(' ');
    expect(line).toContain('-err_detect ignore_err');
    expect(line).toContain('-readrate 1.0 -readrate_catchup 1.04 -i /app/data/media/intro.mp4');
    expect(line).not.toContain('-reconnect');
    expect(line).not.toContain('Referer:');
    expect(line).toContain('-max_muxing_queue_size 1024');
    expect(line).toContain('tcp://127.0.0.1:12345?tcp_nodelay=1');
  });

  it('seeks local videos with -ss before the input', () => {
    const args = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream: { ...stream, url: '/app/data/media/intro.mp4' },
      relay,
      seekSeconds: 61.5,
    });
    const line = args.join(' ');
    expect(line).toContain('-ss 61.500 -readrate 1.0 -readrate_catchup 1.04 -i /app/data/media/intro.mp4');
  });

  it('re-encodes non-H.264 sources with downscaling to target resolution', () => {
    const args = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream: { ...stream, vcodec: 'hevc', isH264: false },
      relay,
    });
    const line = args.join(' ');
    expect(line).toContain(
      "-vf scale=w='min(iw,720)':h='min(ih,1280)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    );
    expect(line).toContain('libx264');
    expect(line).toContain('-b:v 4000k');
    expect(line).toContain('-r 25');
    expect(line).toContain('-g 50');
    expect(line).toContain('-max_muxing_queue_size 1024');
  });

  it('re-encodes on forceReencode with the configured fps', () => {
    const args = buildSourceCommand({
      media,
      settings: { ...DEFAULT_SETTINGS, video: { ...DEFAULT_SETTINGS.video, fps: 20 } },
      streamer,
      stream,
      relay,
      forceReencode: true,
    });
    const line = args.join(' ');
    expect(line).toContain('-r 20');
    expect(line).toContain('-g 40');
    expect(line).not.toContain('-c:v copy');
  });

  it('adds a timestamp offset when a source is restarted', () => {
    const args = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream,
      relay,
      timestampOffset: 42.5,
    });
    const line = args.join(' ');
    expect(line).toContain('-output_ts_offset 42.500');
  });

  it('emits rawvideo and s16le PCM to the compositor alongside relay MPEG-TS', () => {
    const compositor = { host: '127.0.0.1', videoPort: 19352, audioPort: 19353 };
    const srcArgs = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream,
      relay,
      compositor,
    }).join(' ');
    expect(srcArgs).toContain('tcp://127.0.0.1:19352?tcp_nodelay=1');
    expect(srcArgs).toContain('tcp://127.0.0.1:19353?tcp_nodelay=1');
    expect(srcArgs).toContain('-f rawvideo -pix_fmt yuv420p');
    expect(srcArgs).toContain('-f s16le -ar 48000 -ac 2');

    const copyArgs = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream,
      relay,
      compositor,
      forceReencode: true,
    }).join(' ');
    expect(copyArgs).toContain('-c:v copy -c:a copy');

    const av1CompositorArgs = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream: { ...stream, vcodec: 'av1', isH264: false },
      relay,
      compositor,
    }).join(' ');
    expect(av1CompositorArgs).toContain('-preset ultrafast');
    expect(av1CompositorArgs).not.toContain('-preset veryfast');

    const pauseArgs = buildPauseCommand({
      media,
      settings: DEFAULT_SETTINGS,
      relay,
      text: 'Pause',
      subtext: 'Gleich zurück',
      compositor,
    }).join(' ');
    expect(pauseArgs).toContain('tcp://127.0.0.1:19352?tcp_nodelay=1');
    expect(pauseArgs).toContain('tcp://127.0.0.1:19353?tcp_nodelay=1');
  });

  it('reads rawvideo (pipe:0) and s16le PCM (pipe:6) in compositor sink mode', () => {
    const line = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'stream-key',
      relay,
      compositor: true,
      overlayInput: { width: 320, height: 180, x: 10, y: 20, fps: 10, fd: 3 },
      soundboardInput: { fd: 5, ducking: true, duckDb: -12 },
    }).join(' ');
    expect(line).toContain('-f rawvideo -pixel_format yuv420p -video_size 720x1280 -framerate 25 -i pipe:0');
    expect(line).toContain('-f s16le -ar 48000 -ac 2 -i pipe:6');
    expect(line).toContain('[base][2:v]overlay=10:20');
    expect(line).toContain('[1:a]asetpts=PTS-STARTPTS');
    expect(line).toContain('[3:a]aformat=sample_rates=48000:channel_layouts=stereo[board]');
    expect(line).not.toContain('tcp://127.0.0.1:12346');
  });

  it('builds a CBR sink for YouTube with the configured canvas', () => {
    const args = buildSinkCommand({
      media,
      settings: {
        ...DEFAULT_SETTINGS,
        video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720', fps: 30 },
      },
      key: 'abc-def',
      relay,
      overlayFilters: ['drawtext=text=Test'],
    });
    expect(args[0]).toBe('-hide_banner');
    expect(args).not.toContain('ffmpeg');
    const line = args.join(' ');
    expect(line).toContain('scale=1280:720:force_original_aspect_ratio=decrease');
    expect(line).toContain('fps=30');
    expect(line).toContain('drawtext=text=Test');
    expect(line).toContain('-err_detect ignore_err');
    expect(line).toContain('nal-hrd=cbr:filler=1:force-cfr=1:aud=1');
    expect(line).toContain('-force_key_frames expr:gte(t,n_forced*2)');
    expect(line).toContain('setpts=PTS-STARTPTS');
    expect(line).toContain(
      'asetpts=PTS-STARTPTS,aresample=async=1000:min_comp=0.01:min_hard_comp=0.2:first_pts=0:osr=48000:osf=fltp:ochl=stereo',
    );
    expect(line).toContain('-avoid_negative_ts make_zero');
    expect(line).toContain('-bufsize 4000k');
    expect(line).not.toContain('-readrate');
    expect(line).not.toContain('realtime=');
    expect(line).toContain('-max_interleave_delta 0');
    expect(line).toContain('-flush_packets 1');
    expect(line).toContain('-tcp_nodelay 1 -rw_timeout 15000000 rtmp://a.rtmp.youtube.com/live2/abc-def');
    expect(line).toContain('tcp://127.0.0.1:12346?tcp_nodelay=1');
    expect(line).not.toContain('-rw_timeout 15000000 -f mpegts');
  });

  it('applies the configurable sink rw_timeout (default 15s, custom 45s)', () => {
    const defaults = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'abc-def',
      relay,
    });
    expect(defaults.join(' ')).toContain('-tcp_nodelay 1 -rw_timeout 15000000');

    const custom = buildSinkCommand({
      media,
      settings: { ...DEFAULT_SETTINGS, sink: { rw_timeout_seconds: 45 } },
      key: 'abc-def',
      relay,
    });
    expect(custom.join(' ')).toContain('-rw_timeout 45000000');
  });

  it('uses a hardware encoder override for the sink instead of libx264', () => {
    const args = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'abc-def',
      relay,
      encoder: 'h264_qsv',
    });
    const line = args.join(' ');
    expect(line).toContain('-c:v h264_qsv');
    expect(line).toContain('-pix_fmt nv12');
    expect(line).toContain('-look_ahead 0');
    expect(line).not.toContain('libx264');
    expect(line).not.toContain('nal-hrd=cbr:filler=1');
  });

  it('configures h264 tune on the sink command (#58)', () => {
    const defaultArgs = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'abc-def',
      relay,
      encoder: 'libx264',
    });
    expect(defaultArgs.join(' ')).toContain('-tune zerolatency');

    const filmSettings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, tune: 'film' as const },
    };
    const filmArgs = buildSinkCommand({
      media,
      settings: filmSettings,
      key: 'abc-def',
      relay,
      encoder: 'libx264',
    });
    expect(filmArgs.join(' ')).toContain('-tune film');

    const offSettings = {
      ...DEFAULT_SETTINGS,
      video: { ...DEFAULT_SETTINGS.video, tune: 'off' as const },
    };
    const offArgs = buildSinkCommand({
      media,
      settings: offSettings,
      key: 'abc-def',
      relay,
      encoder: 'libx264',
    });
    expect(offArgs.join(' ')).not.toContain('-tune');
  });

  it('uses the encoder override for source re-encodes', () => {
    const args = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream: { ...stream, vcodec: 'vp9', isH264: false },
      relay,
      encoder: 'h264_nvenc',
    });
    const line = args.join(' ');
    expect(line).toContain('-c:v h264_nvenc');
    expect(line).toContain('-preset p2');
    expect(line).not.toContain('libx264');
  });

  it('skips x264-only stillimage tuning when a slate uses hardware encoding', () => {
    const args = buildPauseCommand({
      media,
      settings: DEFAULT_SETTINGS,
      relay,
      text: 'Pause',
      subtext: 'Gleich weiter',
      background: '/app/data/pause/background.png',
      encoder: 'h264_amf',
    });
    const line = args.join(' ');
    expect(line).toContain('-c:v h264_amf');
    expect(line).not.toContain('stillimage');
    expect(line).not.toContain('libx264');
  });

  it('scales and pads the fallback video to output resolution in non-compositor mode', () => {
    const legacy = buildSinkCommand({
      media,
      key: 'abc-def',
      relay,
      settings: { ...DEFAULT_SETTINGS, video: { ...DEFAULT_SETTINGS.video, resolution: '1280x720' } },
    }).join(' ');
    expect(legacy).toContain('scale=1280:720:force_original_aspect_ratio=decrease');
    expect(legacy).toContain('pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black');
    expect(legacy).not.toContain('crop=');
  });

  it('adds a canvas overlay input without using -vf', () => {
    const args = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'abc-def',
      relay,
      overlayFilters: ['drawtext=text=Clock'],
      overlayInput: { width: 640, height: 400, x: 32, y: 800, fps: 10 },
    });
    const line = args.join(' ');
    expect(line).toContain('-f rawvideo');
    expect(line).toContain('-pixel_format rgba');
    expect(line).toContain('-video_size 640x400');
    expect(line).toContain('-i pipe:3');
    expect(line).toContain('-filter_complex');
    expect(line).toContain('overlay=32:800');
    expect(line).toContain('drawtext=text=Clock');
    expect(line).not.toContain('-vf ');
  });

  it('supports full RTMP URLs and backup ingest', () => {    expect(youtubeUrls({ ...media, youtubeBackup: false }, 'rtmp://custom/live/key')).toEqual([
      'rtmp://custom/live/key',
    ]);
    expect(youtubeUrls({ ...media, youtubeBackup: true }, 'key')).toEqual([
      'rtmp://a.rtmp.youtube.com/live2/key',
      'rtmp://b.rtmp.youtube.com/live2/key?backup=1',
    ]);

    const args = buildSinkCommand({
      media: { ...media, youtubeBackup: true },
      settings: DEFAULT_SETTINGS,
      key: 'key',
      relay,
    });
    expect(args.filter((value) => value === 'flv')).toHaveLength(2);
    expect(args.filter((value) => value === '-rw_timeout')).toHaveLength(2);
    expect(args).toContain('rtmp://b.rtmp.youtube.com/live2/key?backup=1');
  });

  it('routes the sink output through the selected YouTube ingest endpoint', () => {
    const effective = effectiveYoutubeRtmpUrl(media, {
      ...DEFAULT_SETTINGS,
      youtube: { ...DEFAULT_SETTINGS.youtube, rtmp_url: 'rtmp://b.rtmp.youtube.com/live2' },
    });
    expect(effective).toBe('rtmp://b.rtmp.youtube.com/live2');

    const overridden = buildSinkCommand({
      media,
      settings: {
        ...DEFAULT_SETTINGS,
        youtube: { ...DEFAULT_SETTINGS.youtube, rtmp_url: 'rtmp://b.rtmp.youtube.com/live2' },
      },
      key: 'key',
      relay,
    });
    expect(overridden).toContain('rtmp://b.rtmp.youtube.com/live2/key');
    expect(overridden.join(' ')).not.toContain('rtmp://a.rtmp.youtube.com/live2/key');

    // An empty selection keeps the environment-configured default.
    expect(effectiveYoutubeRtmpUrl(media, DEFAULT_SETTINGS)).toBe('rtmp://a.rtmp.youtube.com/live2');
    const defaulted = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'key',
      relay,
    });
    expect(defaulted).toContain('rtmp://a.rtmp.youtube.com/live2/key');
  });

  it('builds a one-frame preview with the slate drawtext layers', () => {
    const args = buildPausePreviewArgs({
      media,
      settings: DEFAULT_SETTINGS,
      text: 'Pause: gleich weiter',
      subtext: 'Bitte warten',
      fontFile: '/usr/share/fonts/dejavu/DejaVuSans.ttf',
      output: '/tmp/preview.png',
    });
    const line = args.join(' ');
    expect(args).toContain('-frames:v');
    expect(line).toContain('color=c=0x101820');
    expect(line).toContain('drawtext=');
    expect(line).toContain('Pause\\: gleich weiter');
    expect(line).toContain('-f image2');
    expect(args.at(-1)).toBe('/tmp/preview.png');
  });

  it('only skips drawtext for the pre-titled RELAY templates', () => {
    const filters = (background: string) => buildSlateFilters({
      settings: DEFAULT_SETTINGS,
      background,
      text: 'Kurze Pause',
      subtext: 'Bis gleich',
      fontFile: '/font.ttf',
    }).join(',');
    const dir = '/srv/relay/current/web/dist/slates';
    expect(filters(`${dir}/relay-startup-horizontal-1280x720.png`)).not.toContain('drawtext=');
    expect(filters(`${dir}/relay-pause-vertical-720x1280.mp4`)).not.toContain('drawtext=');
    expect(filters(`${dir}/relay-pause-studio-1280x720.png`)).toContain('scale=');
    expect(filters(`${dir}/relay-slate-horizontal-1280x720.png`)).toContain('drawtext=');
    expect(filters('/data/pause/relay-pause-horizontal-1280x720.png')).toContain('drawtext=');
  });

  it('applies fit and text color to preview filters', () => {
    const filters = buildSlateFilters({
      settings: DEFAULT_SETTINGS,
      background: '/tmp/background.mp4',
      text: 'Pause',
      subtext: '',
      fontFile: '/font.ttf',
      textColor: '#ff0000',
      fit: 'contain',
    });
    const line = filters.join(',');
    expect(line).toContain('force_original_aspect_ratio=decrease');
    expect(line).toContain('pad=');
    expect(line).toContain('fontcolor=#ff0000');
  });

  it('builds a pause slate with text', () => {
    const args = buildPauseCommand({
      media,
      settings: DEFAULT_SETTINGS,
      relay,
      text: 'Pause: gleich weiter',
      subtext: 'Bitte warten',
      fontFile: '/usr/share/fonts/dejavu/DejaVuSans.ttf',
      timestampOffset: 12,
    });
    const line = args.join(' ');
    expect(args[0]).toBe('-hide_banner');
    expect(line).toContain('color=c=0x101820');
    expect(line).toContain('Pause\\: gleich weiter');
    expect(line).toContain('tcp://127.0.0.1:12345?tcp_nodelay=1');
    expect(line).toContain('-output_ts_offset 12.000');
    expect(line).toContain('-keyint_min 50 -sc_threshold 0');
  });

  it('uses a looping video background with cover fit', () => {
    const args = buildPauseCommand({
      media,
      settings: DEFAULT_SETTINGS,
      relay,
      text: 'Pause',
      subtext: 'Gleich weiter',
      fontFile: '/usr/share/fonts/dejavu/DejaVuSans.ttf',
      background: '/app/data/pause/loop.webm',
      textColor: '#ffcc00',
      fit: 'cover',
    });
    const line = args.join(' ');
    expect(line).toContain('-stream_loop -1 -re -i /app/data/pause/loop.webm');
    expect(line).toContain('scale=720:1280:force_original_aspect_ratio=increase');
    expect(line).toContain('crop=720:1280');
    expect(line).toContain('fontcolor=#ffcc00');
    expect(line).not.toContain('-tune stillimage');
  });

  it('loops static images and keeps stillimage tuning', () => {
    const args = buildPauseCommand({
      media,
      settings: DEFAULT_SETTINGS,
      relay,
      text: 'Pause',
      subtext: 'Gleich weiter',
      background: '/app/data/pause/background.png',
      fit: 'contain',
    });
    const line = args.join(' ');
    expect(line).toContain('-loop 1 -re -i /app/data/pause/background.png');
    expect(line).toContain('force_original_aspect_ratio=decrease');
    expect(line).toContain('pad=720:1280');
    expect(line).toContain('-tune stillimage');
  });

  it('stretches backgrounds to the exact output resolution', () => {
    const args = buildPauseCommand({
      media,
      settings: DEFAULT_SETTINGS,
      relay,
      text: 'Pause',
      subtext: 'Gleich weiter',
      background: '/app/data/pause/portrait.mp4',
      fit: 'stretch',
    });
    const line = args.join(' ');
    expect(line).toContain('scale=720:1280');
    expect(line).not.toContain('force_original_aspect_ratio');
    expect(line).not.toContain('crop=720:1280');
    expect(line).not.toContain('pad=720:1280');
  });
});

describe('resolver', () => {
  it('builds yt-dlp arguments', () => {
    const args = buildResolveArgs(streamer, { cookiesFile: '/nonexistent', media });
    expect(args[0]).toBe('--dump-single-json');
    expect(args).not.toContain('yt-dlp');
    expect(args).toContain('--dump-single-json');
    expect(args.at(-1)).toBe('https://www.tiktok.com/@alpha/live');
  });

  it('prefers H.264 and respects the quality ceiling', () => {
    const format = selectFormat(
      {
        formats: [
          { url: 'a', vcodec: 'hvc1', height: 1080, quality: 10 },
          { url: 'b', vcodec: 'avc1', height: 720, tbr: 2000 },
          { url: 'c', vcodec: 'avc1', height: 480, tbr: 1000 },
        ],
      },
      { quality: '720p' },
    );
    expect(format.url).toBe('b');
    expect(format.isH264).toBe(true);
  });

  it('falls back to the best available format when no H.264 exists', () => {
    const format = selectFormat({
      formats: [{ url: 'a', vcodec: 'hvc1', height: 1080 }],
    });
    expect(format.url).toBe('a');
    expect(format.isH264).toBe(false);
  });

  it('reports offline streams with a domain error', async () => {
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent',
      runner: async () => ({
        code: 1,
        stdout: '',
        stderr: 'ERROR: [TikTokLive] user is not currently live',
      }),
      apiLive: async () => {
        throw new StreamerOfflineError('@alpha ist aktuell nicht live');
      },
    });
    await expect(resolver.resolve(streamer)).rejects.toThrow(/nicht live/);
  });

  it('falls back to the TikTok mobile API when yt-dlp reports offline', async () => {
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent',
      runner: async () => ({
        code: 1,
        stdout: '',
        stderr: 'ERROR: [TikTokLive] user is not currently live',
      }),
      apiLive: async () => ({
        url: 'https://cdn/api-live.flv',
        vcodec: 'h264',
        height: 1440,
        formatId: 'api-live-hd',
        isH264: true,
        title: 'Fallback',
        resolvedAt: new Date(),
      }),
    });
    const resolved = await resolver.resolve(streamer);
    expect(resolved.url).toBe('https://cdn/api-live.flv');
    expect(resolved.height).toBe(1440);
  });

  it('parses the TikTok mobile live-room response', () => {
    const streamData = JSON.stringify({
      data: {
        hd: {
          main: {
            flv: 'https://cdn/live.flv',
            sdk_params: JSON.stringify({
              VCodec: 'h264',
              vbitrate: 1000000,
              resolution: '720x1440',
            }),
          },
        },
        ao: { main: { flv: 'https://cdn/audio.flv' } },
      },
    });
    const parsed = parseApiLivePayload(
      {
        data: {
          user: { status: 2, uniqueId: 'alpha' },
          liveRoom: {
            status: 2,
            title: 'Live',
            streamData: { pull_data: { stream_data: streamData } },
          },
        },
      },
      'best',
    );
    expect(parsed.url).toBe('https://cdn/live.flv');
    expect(parsed.height).toBe(1440);
    expect(parsed.isH264).toBe(true);
    expect(parsed.formatId).toBe('api-live-hd');
  });

  it('reports offline when the mobile API room is not live', () => {
    expect(() =>
      parseApiLivePayload({ data: { user: { status: 4 }, liveRoom: { status: 4 } } }, 'best'),
    ).toThrow(/keinen aktiven Live-Room/);
  });

  it('passes the cookie file of the pinned streamer session (#95)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-resolver-'));
    const cookieFile = join(dir, 'pinned.txt');
    writeFileSync(cookieFile, '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tpinned\n');
    let captured: string[] = [];
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent/global.txt',
      settings: {
        source: { reencode: 'on_reconnect', uri_cache_minutes: 3, cookie_mode: 'always' },
      } as never,
      sessionFor: () => ({ cookieFile, cookieHeader: 'sessionid=pinned' }),
      runner: async (_bin, args) => {
        captured = args as string[];
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            is_live: true,
            title: 'Test',
            formats: [{ url: 'https://cdn/x.flv', vcodec: 'avc1', height: 720 }],
          }),
        };
      },
    });
    try {
      await resolver.resolve(streamer);
      const index = captured.indexOf('--cookies');
      expect(index).toBeGreaterThan(-1);
      expect(captured[index + 1]).toBe(cookieFile);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tries anonymous yt-dlp first and falls back to cookie only when auth is required (cookie_mode=fallback)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-resolver-anon-'));
    const cookieFile = join(dir, 'pinned.txt');
    writeFileSync(cookieFile, '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tpinned\n');
    const calls: string[][] = [];
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent/global.txt',
      settings: {
        source: { reencode: 'on_reconnect', uri_cache_minutes: 0, cookie_mode: 'fallback' },
      } as never,
      sessionFor: () => ({ cookieFile, cookieHeader: 'sessionid=pinned' }),
      runner: async (_bin, args) => {
        const list = args as string[];
        calls.push(list);
        if (!list.includes('--cookies')) {
          return {
            code: 1,
            stderr: 'ERROR: HTTP Error 403: Forbidden (login required)',
            stdout: '',
          };
        }
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            is_live: true,
            title: '18+ Test',
            formats: [{ url: 'https://cdn/x.flv', vcodec: 'avc1', height: 720 }],
          }),
        };
      },
    });
    try {
      const resolved = await resolver.resolve(streamer);
      expect(resolved.url).toBe('https://cdn/x.flv');
      expect(calls).toHaveLength(2);
      expect(calls[0]).not.toContain('--cookies');
      expect(calls[1]).toContain('--cookies');
      expect(calls[1]?.[calls[1].indexOf('--cookies') + 1]).toBe(cookieFile);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never sends cookies when cookie_mode=never', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-resolver-never-'));
    const cookieFile = join(dir, 'pinned.txt');
    writeFileSync(cookieFile, '# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tpinned\n');
    const calls: string[][] = [];
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent/global.txt',
      settings: {
        source: { reencode: 'on_reconnect', uri_cache_minutes: 0, cookie_mode: 'never' },
      } as never,
      sessionFor: () => ({ cookieFile, cookieHeader: 'sessionid=pinned' }),
      apiLive: async () => {
        throw new Error('offline');
      },
      runner: async (_bin, args) => {
        calls.push(args as string[]);
        return {
          code: 1,
          stderr: 'ERROR: HTTP Error 403: Forbidden',
          stdout: '',
        };
      },
    });
    try {
      await expect(resolver.resolve(streamer)).rejects.toThrow(/403/);
      expect(calls).toHaveLength(1);
      expect(calls[0]).not.toContain('--cookies');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses a dumped JSON document', async () => {
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent',
      runner: async () => ({
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          is_live: true,
          title: 'Test',
          formats: [{ url: 'https://cdn/x.flv', vcodec: 'avc1', height: 720 }],
        }),
      }),
    });
    const resolved = await resolver.resolve(streamer);
    expect(resolved.url).toBe('https://cdn/x.flv');
    expect(resolved.height).toBe(720);
  });

  it('extracts roomId from __UNIVERSAL_DATA_FOR_REHYDRATION__ and falls back to webcast/room/info on empty api-live body', async () => {
    const liveHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': {
          statusCode: 0,
          userInfo: { user: { roomId: '7716503209082112807', nickname: 'Ugur' } },
        },
      },
    })}</script>`;
    const offlineHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': { statusCode: 0, userInfo: { user: { roomId: '' } } },
      },
    })}</script>`;

    expect(extractProfileRoomStatus(liveHtml)).toEqual({
      state: 'live',
      roomId: '7716503209082112807',
      nickname: 'Ugur',
    });
    expect(extractProfileRoomStatus(offlineHtml)).toEqual({ state: 'offline', nickname: undefined });

    const fetchMock = vi.fn(async (input: string | URL) => {
      const target = String(input);
      if (target.includes('/api-live/user/room')) {
        return { ok: true, status: 200, text: async () => '' };
      }
      if (target.includes('/webcast/room/info/')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: {
                id_str: '7716503209082112807',
                status: 2,
                title: 'Abendtalk',
                user_count: 1936,
                owner: { display_id: 'ugursindy47', nickname: 'Ugur' },
                stream_url: {
                  flv_pull_url: { HD1: 'https://pull.tiktokcdn.com/stage/stream_hd.flv' },
                },
              },
            }),
        };
      }
      return { ok: true, status: 200, text: async () => liveHtml };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const fetched = await fetchTikTokRoomPayload({ handle: 'ugursindy47' });
      expect(fetched.ok).toBe(true);
      expect(fetched.apiLiveEmpty).toBe(true);
      const parsed = parseApiLivePayload(fetched.payload, 'best');
      expect(parsed.url).toBe('https://pull.tiktokcdn.com/stage/stream_hd.flv');
      expect(parsed.height).toBe(720);
      expect(parsed.title).toBe('Abendtalk');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('extracts live/offline/unknown status from /@handle/live SIGI_STATE even when offline keeps previous roomId', () => {
    const liveSigi = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      LiveRoom: {
        liveRoomUserInfo: {
          user: { status: 2, roomId: '7719494241117834023', nickname: 'DKM' },
          liveRoom: { status: 2 },
        },
      },
    })}</script>`;
    const offlineSigiWithPreviousRoom = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      LiveRoom: {
        liveRoomUserInfo: {
          user: { status: 4, roomId: '7715237959147342606', nickname: 'TikTok' },
          liveRoom: { status: 4 },
        },
      },
    })}</script>`;
    const unknownSigi = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      LiveRoom: {
        liveRoomUserInfo: {
          user: null,
        },
      },
    })}</script>`;

    expect(extractProfileRoomStatus(liveSigi)).toEqual({
      state: 'live',
      roomId: '7719494241117834023',
      nickname: 'DKM',
    });
    expect(extractProfileRoomStatus(offlineSigiWithPreviousRoom)).toEqual({
      state: 'offline',
      nickname: 'TikTok',
    });
    expect(extractProfileRoomStatus(unknownSigi)).toEqual({ state: 'unknown' });
  });

  it('falls back to /@handle/live SIGI_STATE + webcast/room/info when api-live returns 403 and profile serves SlardarWAF', async () => {
    const liveSigi = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      LiveRoom: {
        liveRoomUserInfo: {
          user: { status: 2, roomId: '7719494241117834023', nickname: 'DKM' },
          liveRoom: { status: 2 },
        },
      },
    })}</script>`;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const target = String(input);
      if (target.includes('/api-live/user/room')) {
        return { ok: false, status: 403, text: async () => '' };
      }
      if (target.endsWith('/@dkm_real_moflix/live')) {
        return { ok: true, status: 200, text: async () => liveSigi };
      }
      if (target.endsWith('/@dkm_real_moflix')) {
        return {
          ok: true,
          status: 200,
          text: async () => '<html><script id="slardar-config">{"slardarClient":"SlardarWAF"}</script></html>',
        };
      }
      if (target.includes('/webcast/room/info/')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: {
                id_str: '7719494241117834023',
                status: 2,
                title: 'Moin',
                owner: { display_id: 'dkm_real_moflix', nickname: 'DKM' },
                stream_url: {
                  flv_pull_url: { HD1: 'https://pull.tiktokcdn.com/stage/stream_hd.flv' },
                },
              },
            }),
        };
      }
      return { ok: false, status: 404, text: async () => '' };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const fetched = await fetchTikTokRoomPayload({ handle: 'dkm_real_moflix' });
      expect(fetched.ok).toBe(true);
      expect(fetched.apiLiveEmpty).toBe(true);
      const parsed = parseApiLivePayload(fetched.payload, 'best');
      expect(parsed.url).toBe('https://pull.tiktokcdn.com/stage/stream_hd.flv');
      expect(parsed.title).toBe('Moin');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves live stream from /@handle webapp.user-detail + webcast/room/info even when api-live is empty 200 and /@handle/live only has CurrentRoom', async () => {
    const emptyLiveHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: { 'webapp.app-context': { language: 'de' } },
    })}</script><script id="SIGI_STATE" type="application/json">${JSON.stringify({
      CurrentRoom: { roomInfo: null, roomId: '' },
    })}</script>`;
    const profileLiveHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': {
          statusCode: 0,
          userInfo: { user: { uniqueId: 'ben187erz', roomId: '7719943721156250401', nickname: 'Ben' } },
        },
      },
    })}</script>`;

    expect(extractProfileRoomStatus(emptyLiveHtml)).toEqual({ state: 'unknown' });

    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const target = String(input);
        calls.push(target);
        if (target.includes('/api-live/user/room')) {
          return { ok: true, status: 200, text: async () => '' };
        }
        if (target.endsWith('/@ben187erz/live')) {
          return { ok: true, status: 200, text: async () => emptyLiveHtml };
        }
        if (target.endsWith('/@ben187erz')) {
          return { ok: true, status: 200, text: async () => profileLiveHtml };
        }
        if (target.includes('/webcast/room/info/')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                data: {
                  id_str: '7719943721156250401',
                  status: 2,
                  title: 'Lass uns reden',
                  user_count: 5,
                  owner: { display_id: 'ben187erz', nickname: 'Ben' },
                  stream_url: {
                    flv_pull_url: { HD1: 'https://pull.tiktokcdn.com/stage/ben_hd.flv' },
                  },
                },
              }),
          };
        }
        return { ok: false, status: 404, text: async () => '' };
      }),
    );

    try {
      const resolver = new TikTokResolver({
        media,
        logger: pino({ level: 'silent' }),
        cookiesFile: '/nonexistent',
        runner: async () => ({
          code: 1,
          stderr: 'ERROR: [tiktok:live] ben187erz: The channel is not currently live',
          stdout: '',
        }),
      });
      const resolved = await resolver.resolve({ ...streamer, tiktok: 'ben187erz' });
      expect(resolved.url).toBe('https://pull.tiktokcdn.com/stage/ben_hd.flv');
      expect(resolved.title).toBe('Lass uns reden');
      expect(calls.some((url) => url.endsWith('/@ben187erz'))).toBe(true);
      expect(calls.some((url) => url.endsWith('/@ben187erz/live'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves StreamerOfflineError when /@handle returns statusCode 209002 and /@handle/live lacks LiveRoom', async () => {
    const emptyLiveHtml = `<script id="SIGI_STATE" type="application/json">${JSON.stringify({
      CurrentRoom: { roomInfo: null, roomId: '' },
    })}</script>`;
    const missingUserHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': { statusCode: 209002, statusMsg: '', needFix: true },
      },
    })}</script>`;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const target = String(input);
        if (target.includes('/api-live/user/room')) {
          return { ok: true, status: 200, text: async () => '' };
        }
        if (target.endsWith('/@luecker/live')) {
          return { ok: true, status: 200, text: async () => emptyLiveHtml };
        }
        if (target.endsWith('/@luecker')) {
          return { ok: true, status: 200, text: async () => missingUserHtml };
        }
        return { ok: false, status: 404, text: async () => '' };
      }),
    );

    try {
      const resolver = new TikTokResolver({
        media,
        logger: pino({ level: 'silent' }),
        cookiesFile: '/nonexistent',
        runner: async () => ({
          code: 1,
          stderr: 'ERROR: [tiktok:live] luecker: The channel is not currently live',
          stdout: '',
        }),
      });
      await expect(resolver.resolve({ ...streamer, tiktok: 'luecker' })).rejects.toBeInstanceOf(
        StreamerOfflineError,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caches resolved live URIs for the configured minutes, honours bypass/0-min/CDN expire, and supports invalidation', async () => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    let resolveCount = 0;
    const roomCache = new TikTokRoomCache();
    const resolver = new TikTokResolver({
      media,
      logger: pino({ level: 'silent' }),
      cookiesFile: '/nonexistent',
      settings: {
        ...DEFAULT_SETTINGS,
        source: { ...DEFAULT_SETTINGS.source, uri_cache_minutes: 3 },
      },
      roomCache,
      runner: async () => {
        resolveCount += 1;
        const expireSec = Math.floor((Date.now() + 600_000) / 1000);
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            id: '7716503209082112807',
            is_live: true,
            title: `Live-${resolveCount}`,
            formats: [
              {
                url: `https://cdn/stream_${resolveCount}.flv?expire=${expireSec}`,
                vcodec: 'avc1',
                height: 720,
              },
            ],
          }),
        };
      },
    });

    try {
      const first = await resolver.resolve(streamer);
      expect(resolveCount).toBe(1);
      expect(first.title).toBe('Live-1');
      // RoomId from yt-dlp is also retained in the shared room cache.
      expect(roomCache.getRoomId(streamer.tiktok)).toBe('7716503209082112807');

      // Within 3 minutes -> served from URI cache with zero runner calls.
      vi.advanceTimersByTime(2 * 60_000);
      const second = await resolver.resolve(streamer);
      expect(resolveCount).toBe(1);
      expect(second.url).toBe(first.url);

      // bypassUriCache forces fresh lookup (uses known roomId or runner when mocked).
      roomCache.clearRoomId(streamer.tiktok);
      const refreshed = await resolver.resolve(streamer, { bypassUriCache: true });
      expect(resolveCount).toBe(2);
      expect(refreshed.title).toBe('Live-2');

      // Invalidate clears URI entry.
      resolver.invalidate(streamer, 'stream');
      roomCache.clearRoomId(streamer.tiktok);
      await resolver.resolve(streamer);
      expect(resolveCount).toBe(3);

      // Expired after 3 minutes -> re-resolves.
      vi.advanceTimersByTime(3 * 60_000 + 1);
      roomCache.clearRoomId(streamer.tiktok);
      await resolver.resolve(streamer);
      expect(resolveCount).toBe(4);

      // Setting uri_cache_minutes = 0 disables URI caching immediately.
      resolver.updateSettings({
        ...DEFAULT_SETTINGS,
        source: { ...DEFAULT_SETTINGS.source, uri_cache_minutes: 0 },
      });
      roomCache.clearRoomId(streamer.tiktok);
      await resolver.resolve(streamer);
      expect(resolveCount).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves directly via webcast.tiktok.com when roomId is cached without calling yt-dlp or www.tiktok.com', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const target = String(input);
        calls.push(target);
        if (target.includes('webcast.tiktok.com/webcast/room/info/')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                data: {
                  id_str: '7716503209082112807',
                  status: 2,
                  title: 'Webcast Fast Path',
                  owner: { display_id: 'alpha', nickname: 'Alpha' },
                  stream_url: {
                    flv_pull_url: { HD1: 'https://pull.tiktokcdn.com/stage/fast_hd.flv' },
                  },
                },
              }),
          };
        }
        return { ok: false, status: 403, text: async () => 'Access Denied' };
      }),
    );

    const runnerSpy = vi.fn(async () => ({ code: 1, stdout: '', stderr: 'should not run' }));
    const roomCache = new TikTokRoomCache();
    roomCache.rememberRoomId('alpha', '7716503209082112807');

    try {
      const resolver = new TikTokResolver({
        media,
        logger: pino({ level: 'silent' }),
        cookiesFile: '/nonexistent',
        roomCache,
        runner: runnerSpy,
      });
      const resolved = await resolver.resolve(streamer);
      expect(resolved.url).toBe('https://pull.tiktokcdn.com/stage/fast_hd.flv');
      expect(resolved.title).toBe('Webcast Fast Path');
      expect(runnerSpy).not.toHaveBeenCalled();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('webcast.tiktok.com/webcast/room/info/');
      expect(calls.some((url) => url.includes('www.tiktok.com'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not hit /@handle/live fallback when /@handle returns Akamai HTTP 403', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const target = String(input);
        calls.push(target);
        return { ok: false, status: 403, text: async () => '<TITLE>Access Denied</TITLE>' };
      }),
    );

    try {
      const roomCache = new TikTokRoomCache();
      const fetched = await fetchTikTokRoomPayload({
        handle: 'blocked_user',
        roomCache,
      });
      expect(fetched.ok).toBe(false);
      expect(fetched.status).toBe(403);
      expect(calls.some((url) => url.endsWith('/@blocked_user/live'))).toBe(false);
      expect(roomCache.isWafBlocked()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('switches to Mobile Safari UA and sticks to it when Desktop UA receives SlardarWAF', async () => {
    const seenUas: Array<{ url: string; ua: string }> = [];
    const liveHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': {
          statusCode: 0,
          userInfo: { user: { uniqueId: 'mobile_ok', roomId: '7720300791751396135', nickname: 'MobileOk' } },
        },
      },
    })}</script>`;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const target = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const ua = headers['user-agent'] ?? '';
        seenUas.push({ url: target, ua });
        if (target.includes('/api-live/user/room')) {
          return { ok: false, status: 403, text: async () => '' };
        }
        if (ua.includes('iPhone')) {
          return { ok: true, status: 200, text: async () => liveHtml };
        }
        return {
          ok: true,
          status: 200,
          text: async () => '<html><script id="slardar-config">{"slardarClient":"SlardarWAF"}</script></html>',
        };
      }),
    );

    try {
      const roomCache = new TikTokRoomCache();
      const first = await fetchTikTokRoomPayload({
        handle: 'mobile_ok',
        statusOnly: true,
        roomCache,
      });
      expect(first.ok).toBe(true);
      expect(first.roomId).toBe('7720300791751396135');
      expect(roomCache.prefersMobileUa()).toBe(true);
      // Should retry with iPhone UA without hitting /live fallback.
      expect(seenUas.some((c) => c.ua.includes('iPhone'))).toBe(true);
      expect(seenUas.some((c) => c.url.endsWith('/@mobile_ok/live'))).toBe(false);

      // Next uncached handle immediately uses iPhone UA from the first request.
      seenUas.length = 0;
      const second = await fetchTikTokRoomPayload({
        handle: 'mobile_ok_2',
        statusOnly: true,
        skipApiLive: true,
        roomCache,
      });
      expect(second.ok).toBe(true);
      expect(seenUas).toHaveLength(1);
      expect(seenUas[0]!.ua).toContain('iPhone');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('runCommand', () => {
  it('captures output and exit codes', async () => {
    const result = await runCommand(process.execPath, ['-e', 'console.log("ok")']);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('ok');
  });

  it('rejects a missing binary', async () => {
    await expect(runCommand('definitely-not-a-binary', [])).rejects.toThrow(/konnte nicht gestartet/);
  });
});

describe('buildAudioFilter', () => {
  it('uses async resampling only when normalization, gain, and silence detection are off', () => {
    expect(buildAudioFilter(DEFAULT_SETTINGS)).toBe(
      'asetpts=PTS-STARTPTS,aresample=async=1000:min_comp=0.01:min_hard_comp=0.2:first_pts=0:osr=48000:osf=fltp:ochl=stereo',
    );
  });

  it('adds gain, loudnorm with dcshift + trailing aresample, dynaudnorm, and silencedetect', () => {
    const loud = buildAudioFilter({
      ...DEFAULT_SETTINGS,
      audio: {
        ...DEFAULT_SETTINGS.audio,
        normalize: 'loudnorm',
        target_lufs: -16,
        gain_db: 2.5,
        silence_detect: true,
        silence_threshold_db: -45,
        silence_seconds: 12,
      },
    });
    expect(loud).toContain('volume=2.5dB');
    expect(loud).toContain('dcshift=0.00001');
    expect(loud).toContain('loudnorm=I=-16:TP=-1.5:LRA=11');
    expect(loud.indexOf('dcshift=0.00001')).toBeLessThan(loud.indexOf('loudnorm='));
    expect(loud.indexOf('loudnorm=')).toBeLessThan(
      loud.lastIndexOf('aresample=osr=48000:osf=fltp:ochl=stereo'),
    );
    expect(loud).toContain('silencedetect=noise=-45dB:d=12');

    const dyn = buildAudioFilter({
      ...DEFAULT_SETTINGS,
      audio: { ...DEFAULT_SETTINGS.audio, normalize: 'dynaudnorm' },
    });
    expect(dyn).toContain('dynaudnorm=f=25:g=3');
    expect(dyn).not.toContain('dcshift');
  });

  it('promotes sink loglevel to info when silence detection is enabled', () => {
    const args = buildSinkCommand({
      media,
      settings: {
        ...DEFAULT_SETTINGS,
        audio: { ...DEFAULT_SETTINGS.audio, silence_detect: true },
      },
      key: 'abc-def',
      relay,
    });
    const loglevelIndex = args.indexOf('-loglevel');
    expect(loglevelIndex).toBeGreaterThan(-1);
    expect(args[loglevelIndex + 1]).toBe('info');
  });

  it('enforces AAC-LC profile and first_pts=0 in audio filter for iOS compatibility (#66)', () => {
    const filter = buildAudioFilter(DEFAULT_SETTINGS);
    expect(filter).toContain('first_pts=0');
    expect(filter).toContain('aresample=async=1000:min_comp=0.01:min_hard_comp=0.2:first_pts=0');

    const sinkArgs = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'abc-def',
      relay,
    });
    const profileIdx = sinkArgs.indexOf('-profile:a');
    expect(profileIdx).toBeGreaterThan(-1);
    expect(sinkArgs[profileIdx + 1]).toBe('aac_low');
    expect(sinkArgs).toContain('-ar');
    expect(sinkArgs).toContain('48000');
    expect(sinkArgs).toContain('-ac');
    expect(sinkArgs).toContain('2');
  });

  it('delegates video layer positioning to CompositorEngine in compositor mode', () => {
    const layoutSettings = {
      ...DEFAULT_SETTINGS,
      video: {
        ...DEFAULT_SETTINGS.video,
        resolution: '1920x1080' as const,
      },
    };
    const srcArgs = buildSourceCommand({
      streamer,
      stream,
      media,
      settings: layoutSettings,
      relay,
      compositor: { host: '127.0.0.1', videoPort: 5001, audioPort: 5002 },
    });
    const srcVf = srcArgs[srcArgs.indexOf('-vf') + 1];
    expect(srcVf).toContain('scale=1920:1080');

    const sinkArgs = buildSinkCommand({
      media,
      settings: layoutSettings,
      key: 'abc-def',
      relay,
      compositor: true,
    });
    expect(sinkArgs).not.toContain('-vf');
  });

  it('sets minimal probe limits and deep thread queue on raw compositor/overlay/soundboard pipes', () => {
    const sinkArgs = buildSinkCommand({
      media,
      settings: DEFAULT_SETTINGS,
      key: 'abc-def',
      relay,
      compositor: true,
      overlayInput: { width: 1280, height: 720, x: 0, y: 0, fps: 10, fd: 3 },
      soundboardInput: { fd: 5, ducking: true, duckDb: -12 },
    });
    const joined = sinkArgs.join(' ');
    expect(joined).toContain('-probesize 32768 -analyzeduration 0 -thread_queue_size 256 -f rawvideo');
    expect(joined).toContain('-probesize 32768 -analyzeduration 0 -thread_queue_size 256 -f s16le');
    expect(joined).toContain('-probesize 32768 -analyzeduration 0 -thread_queue_size 512 -f rawvideo');
    expect(joined).toContain('-probesize 32768 -analyzeduration 0 -thread_queue_size 512 -f s16le');
  });

  it('taps encoded program output via tee muxer with onfail=ignore and redacts stream keys (#110)', () => {
    const args = buildSinkCommand({
      media: { ...media, youtubeBackup: true },
      settings: DEFAULT_SETTINGS,
      key: 'secret-yt-key',
      relay,
      compositor: true,
      previewEndpoint: { host: '127.0.0.1', port: 44123 },
    });
    const teeIdx = args.indexOf('-f');
    expect(teeIdx).toBeGreaterThan(-1);
    const joined = args.join(' ');
    expect(joined).toContain('-flags +global_header');
    expect(joined).not.toContain('-bsf:a aac_adtstoasc');
    expect(joined).toContain('-f tee');
    const teeArg = args[args.lastIndexOf('-f') + 2]!;
    expect(teeArg).toContain(
      '[f=flv:flvflags=no_duration_filesize:tcp_nodelay=1:rw_timeout=15000000:onfail=abort]rtmp://a.rtmp.youtube.com/live2/secret-yt-key',
    );
    expect(teeArg).toContain(
      '[f=flv:flvflags=no_duration_filesize:tcp_nodelay=1:rw_timeout=15000000:onfail=abort]rtmp://b.rtmp.youtube.com/live2/secret-yt-key?backup=1',
    );
    expect(teeArg).toContain(
      '[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=dump_extra:onfail=ignore]tcp://127.0.0.1:44123?tcp_nodelay=1',
    );

    const redactor = secretRedactor();
    redactor.add('secret-yt-key');
    expect(redactor.apply(teeArg)).not.toContain('secret-yt-key');
  });

  it('applies libx264 on compositor relay branch only on explicit codec fallback', () => {
    const normalReconnect = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream,
      relay,
      compositor: { host: '127.0.0.1', videoPort: 5001, audioPort: 5002 },
      forceReencode: true,
    });
    expect(normalReconnect.join(' ')).toContain('-c:v copy');

    const codecFallback = buildSourceCommand({
      media,
      settings: DEFAULT_SETTINGS,
      streamer,
      stream,
      relay,
      compositor: { host: '127.0.0.1', videoPort: 5001, audioPort: 5002 },
      forceReencode: true,
      forceCodecReencode: true,
    });
    expect(codecFallback.join(' ')).toContain('-c:v libx264');
  });

  it('clears cached roomId on invalid HTTP 200 webcast payload and does not flag apiLiveEmpty on cache fast-path', async () => {
    const roomCache = new TikTokRoomCache();
    roomCache.rememberRoomId('oliverlueckertonline.de', '7720668780690426663');
    roomCache.rememberRoomId('cached_live', '7719999999999999999');

    const fetchMock = vi.fn(async (input: string | URL) => {
      const target = String(input);
      if (target.includes('room_id=7719999999999999999')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: { id_str: '7719999999999999999', status: 2 } }),
        };
      }
      if (target.includes('room_id=7720668780690426663')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: { message: 'user is in blocklist' } }),
        };
      }
      if (target.includes('/api-live/user/room')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              data: {
                user: { uniqueId: 'oliverlueckertonline.de', status: 4, roomId: '', secret: true },
                liveRoom: { status: 4 },
              },
            }),
        };
      }
      return { ok: false, status: 404, text: async () => '' };
    });

    vi.stubGlobal('fetch', fetchMock);
    try {
      const cachedLive = await fetchTikTokRoomPayload({
        handle: 'cached_live',
        statusOnly: true,
        roomCache,
      });
      expect(cachedLive.ok).toBe(true);
      expect(cachedLive.apiLiveEmpty).toBeUndefined();

      const blocked = await fetchTikTokRoomPayload({
        handle: 'oliverlueckertonline.de',
        statusOnly: true,
        roomCache,
      });
      expect(blocked.ok).toBe(true);
      expect(blocked.apiLiveEmpty).toBeFalsy();
      expect(roomCache.getRoomId('oliverlueckertonline.de')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries api-live with cookie when anonymous response is empty HTTP 200 or offline in fallback mode', async () => {
    const streamData = JSON.stringify({
      data: {
        hd: {
          main: {
            flv: 'https://cdn/auth-live.flv',
            sdk_params: JSON.stringify({ VCodec: 'h264', vbitrate: 1000000, resolution: '720x1280' }),
          },
        },
      },
    });
    const cookiesSeen: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const target = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const cookie = headers.cookie ?? null;
        if (target.includes('/api-live/user/room')) {
          cookiesSeen.push(cookie);
          if (!cookie) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({ data: { user: { status: 4 }, liveRoom: { status: 4 } } }),
            };
          }
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                data: {
                  user: { status: 2, uniqueId: 'alpha', roomId: '7721122208407374614' },
                  liveRoom: {
                    status: 2,
                    title: 'Auth Required',
                    streamData: { pull_data: { stream_data: streamData } },
                  },
                },
              }),
          };
        }
        return { ok: false, status: 404, text: async () => '' };
      }),
    );

    try {
      const resolver = new TikTokResolver({
        media,
        logger: pino({ level: 'silent' }),
        cookiesFile: '/nonexistent',
        settings: {
          ...DEFAULT_SETTINGS,
          source: { ...DEFAULT_SETTINGS.source, uri_cache_minutes: 0, cookie_mode: 'fallback' },
        },
        sessionFor: () => ({ cookieFile: null, cookieHeader: 'sessionid=secret' }),
        runner: async () => ({
          code: 1,
          stdout: '',
          stderr: 'ERROR: [TikTokLive] user is not currently live',
        }),
      });
      const resolved = await resolver.resolve(streamer);
      expect(resolved.url).toBe('https://cdn/auth-live.flv');
      expect(cookiesSeen).toEqual([null, 'sessionid=secret']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries api-live with cookie when anonymous response returns empty HTTP 200 body', async () => {
    const streamData = JSON.stringify({
      data: {
        hd: {
          main: {
            flv: 'https://cdn/empty-retry.flv',
            sdk_params: JSON.stringify({ VCodec: 'h264', vbitrate: 1000000, resolution: '720x1280' }),
          },
        },
      },
    });
    const apiCookies: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const target = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const cookie = headers.cookie ?? null;
        if (target.includes('/api-live/user/room')) {
          apiCookies.push(cookie);
          if (!cookie) return { ok: true, status: 200, text: async () => '' };
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                data: {
                  user: { status: 2, uniqueId: 'alpha', roomId: '7721122208407374615' },
                  liveRoom: {
                    status: 2,
                    title: 'Retry OK',
                    streamData: { pull_data: { stream_data: streamData } },
                  },
                },
              }),
          };
        }
        return { ok: true, status: 200, text: async () => '<html></html>' };
      }),
    );

    try {
      const resolver = new TikTokResolver({
        media,
        logger: pino({ level: 'silent' }),
        cookiesFile: '/nonexistent',
        settings: {
          ...DEFAULT_SETTINGS,
          source: { ...DEFAULT_SETTINGS.source, uri_cache_minutes: 0, cookie_mode: 'fallback' },
        },
        sessionFor: () => ({ cookieFile: null, cookieHeader: 'sessionid=secret' }),
        runner: async () => ({
          code: 1,
          stdout: '',
          stderr: 'ERROR: [TikTokLive] user is not currently live',
        }),
      });
      const resolved = await resolver.resolve(streamer);
      expect(resolved.url).toBe('https://cdn/empty-retry.flv');
      expect(apiCookies).toEqual([null, 'sessionid=secret']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('surfaces WAF error instead of masking SlardarWAF as offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const target = String(input);
        if (target.includes('/api-live/user/room')) {
          return { ok: true, status: 200, text: async () => '' };
        }
        return {
          ok: true,
          status: 200,
          text: async () => '<html><script>window._wafchallengeid="abc";</script></html>',
        };
      }),
    );

    try {
      const resolver = new TikTokResolver({
        media,
        logger: pino({ level: 'silent' }),
        cookiesFile: '/nonexistent',
        runner: async () => ({
          code: 1,
          stdout: '',
          stderr: 'ERROR: [TikTokLive] user is not currently live',
        }),
      });
      await expect(resolver.resolve(streamer)).rejects.toThrow(/WAF\/Bot-Schutz/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
