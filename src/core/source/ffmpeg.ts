import type { MediaConfig } from '../config/loader.js';
import type { Settings, StreamerConfig } from '../config/schema.js';
import type { StreamState } from '../events.js';
import type { ResolvedStream } from './tiktok.js';
import {
  buildVideoEncoderArgs,
  currentVideoEncoder,
  type VideoEncoder,
} from '../media/encoders.js';

export interface RelayEndpoint {
  host: string;
  port: number;
}

export interface CompositorEndpoint {
  host: string;
  videoPort: number;
  audioPort: number;
}

export function ingestUrl(relay: RelayEndpoint): string {
  return `tcp://${relay.host}:${relay.port}?tcp_nodelay=1`;
}

export function playbackUrl(relay: RelayEndpoint): string {
  return `tcp://${relay.host}:${relay.port + 1}?tcp_nodelay=1`;
}

export function compositorVideoUrl(compositor: CompositorEndpoint): string {
  return `tcp://${compositor.host}:${compositor.videoPort}?tcp_nodelay=1`;
}

export function compositorAudioUrl(compositor: CompositorEndpoint): string {
  return `tcp://${compositor.host}:${compositor.audioPort}?tcp_nodelay=1`;
}

/**
 * Effective ingest (RTMP) endpoint for the YouTube sink: the dashboard
 * selection from `settings.youtube.rtmp_url` wins, otherwise the
 * environment-configured default is used.
 */
export function effectiveYoutubeRtmpUrl(
  media: Pick<MediaConfig, 'youtubeRtmpUrl'>,
  settings: Pick<Settings, 'youtube'>,
): string {
  const selected = settings.youtube?.rtmp_url?.trim() ?? '';
  return selected || media.youtubeRtmpUrl;
}

export function youtubeUrls(
  media: Pick<MediaConfig, 'youtubeRtmpUrl' | 'youtubeBackup'>,
  key: string,
  rtmpUrlOverride?: string,
): string[] {
  const value = key.trim();
  if (!value) throw new Error('YouTube-Stream-Key ist leer');
  if (/^rtmps?:\/\//i.test(value)) return [value];
  const base = (rtmpUrlOverride?.trim() || media.youtubeRtmpUrl).replace(/\/+$/, '');
  const urls = [`${base}/${value}`];
  if (media.youtubeBackup) {
    urls.push(`rtmp://b.rtmp.youtube.com/live2/${value}?backup=1`);
  }
  return urls;
}

export interface SourceCommandOptions {
  media: MediaConfig;
  settings: Settings;
  streamer: StreamerConfig;
  stream: ResolvedStream;
  relay: RelayEndpoint;
  forceReencode?: boolean;
  /** True after an explicit codec fallback; forces libx264 even in compositor mode. */
  forceCodecReencode?: boolean;
  timestampOffset?: number;
  /** Start offset for local videos (seconds). */
  seekSeconds?: number;
  /** Overrides the probed encoder (tests, diagnostics). */
  encoder?: VideoEncoder;
  /** When set, additionally emits decoded rawvideo/s16le to the OBS-style compositor. */
  compositor?: CompositorEndpoint;
  /** Optional tile dimensions for MultiView compositor output (even-aligned). */
  compositorTargetSize?: { width: number; height: number };
  /** When true, skips the MPEG-TS relay ingest output (for secondary MultiView slots). */
  compositorOnly?: boolean;
  /** When true on a local file source, loops infinitely via -stream_loop -1. */
  loop?: boolean;
}

export function buildSourceCommand(options: SourceCommandOptions): string[] {
  const { media, settings, stream, relay, forceReencode, forceCodecReencode } = options;
  const localFile = stream.url.startsWith('/') || /^file:/i.test(stream.url);
  const isRtmp = stream.url.startsWith('rtmp://') || stream.url.startsWith('rtmps://');
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    media.ffmpegLogLevel,
    '-progress',
    'pipe:1',
    '-nostats',
    '-stats_period',
    '1',
    '-fflags',
    '+genpts',
  ];
  if (localFile) {
    // Local playlist videos must be read at real time with slight catchup headroom
    // so heavy software decoders (e.g. AV1/HEVC/VP9) can recover after brief CPU spikes
    // instead of starving CompositorEngine behind fixed -re pacing.
    // Ignore isolated corrupt packets (common in long HEVC recordings/downloads)
    // instead of letting the decoder abort mid-playback.
    args.push('-err_detect', 'ignore_err');
    if (options.seekSeconds && options.seekSeconds > 0) {
      args.push('-ss', options.seekSeconds.toFixed(3));
    }
    if (options.loop) {
      args.push('-stream_loop', '-1');
    }
    args.push('-readrate', '1.0', '-readrate_catchup', '1.04', '-i', stream.url);
  } else if (isRtmp) {
    args.push(
      '-readrate',
      '1.0',
      '-readrate_catchup',
      '1.04',
      '-rw_timeout',
      '15000000',
      '-i',
      stream.url,
    );
  } else {
    args.push(
      '-readrate',
      '1.0',
      '-readrate_catchup',
      '1.04',
      '-rw_timeout',
      '15000000',
      '-reconnect',
      '1',
      '-reconnect_streamed',
      '1',
      '-reconnect_delay_max',
      '5',
      '-user_agent',
      media.sourceUserAgent,
      '-headers',
      'Referer: https://www.tiktok.com/\r\nAccept: */*\r\n',
      '-i',
      stream.url,
    );
  }
  if (!options.compositorOnly) {
    args.push('-map', '0:v:0?', '-map', '0:a:0?');

    // In compositor mode YouTubeSink reads rawvideo/s16le directly from CompositorEngine,
    // so forceReencode (keyframe-on-reconnect for legacy MPEG-TS sink) does not need to
    // burn an extra libx264 encode on the 19350 relay branch when the stream is already H.264.
    const reencode =
      (!options.compositor && forceReencode) ||
      Boolean(forceCodecReencode) ||
      !stream.isH264 ||
      options.streamer.video_mode === 'reencode';
    if (reencode) {
      const bitrate = settings.video.video_bitrate;
      const [maxW, maxH] = settings.video.resolution.split('x').map(Number) as [number, number];
      args.push(
        // Downscale oversized non-H.264 sources (e.g. 4K HEVC/AV1) to the target
        // canvas ceiling on the MPEG-TS branch so preview/recording re-encoding
        // does not burn full-4K libx264 CPU alongside the compositor and sink.
        '-vf',
        `scale=w='min(iw,${maxW})':h='min(ih,${maxH})':force_original_aspect_ratio=decrease:force_divisible_by=2`,
        '-r',
        String(settings.video.fps),
        ...buildVideoEncoderArgs(options.encoder ?? currentVideoEncoder(), {
          bitrateKbps: bitrate,
          fps: settings.video.fps,
          // In compositor mode the 19350 MPEG-TS branch is only a preview/recording
          // tap (YouTubeSink encodes from CompositorEngine), so use ultrafast to
          // avoid burning extra CPU alongside software decoders like AV1/HEVC.
          preset: options.compositor ? 'ultrafast' : 'veryfast',
          tune: 'zerolatency',
          keyframeLimits: true,
        }),
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-b:a',
        `${settings.video.audio_bitrate}k`,
        '-ar',
        '48000',
        '-ac',
        '2',
      );
    } else {
      args.push('-c:v', 'copy', '-c:a', 'copy');
    }

    args.push(
      '-max_muxing_queue_size',
      '1024',
      '-f',
      'mpegts',
      '-mpegts_flags',
      '+resend_headers',
      '-flush_packets',
      '1',
      '-muxdelay',
      '0',
    );
    if (options.timestampOffset && options.timestampOffset > 0) {
      args.push('-output_ts_offset', options.timestampOffset.toFixed(3));
    }
    args.push(ingestUrl(relay));
  }
  if (options.compositor) {
    const [defaultW, defaultH] = settings.video.resolution.split('x').map(Number) as [number, number];
    const targetW = options.compositorTargetSize
      ? Math.max(2, Math.floor(options.compositorTargetSize.width / 2) * 2)
      : defaultW;
    const targetH = options.compositorTargetSize
      ? Math.max(2, Math.floor(options.compositorTargetSize.height / 2) * 2)
      : defaultH;
    const rawFilters = buildVideoFilters(settings, targetW, targetH).filter(
      (f) => f !== 'setpts=PTS-STARTPTS',
    );
    args.push(
      '-map',
      '0:v:0?',
      '-vf',
      rawFilters.join(','),
      '-max_muxing_queue_size',
      '1024',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(settings.video.fps),
      compositorVideoUrl(options.compositor),
      '-map',
      '0:a:0?',
      '-af',
      'aresample=async=1000:min_comp=0.01:min_hard_comp=0.2:first_pts=0:osr=48000:osf=s16:ochl=stereo',
      '-max_muxing_queue_size',
      '1024',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      compositorAudioUrl(options.compositor),
    );
  }
  return args;
}

export interface SinkOverlayInput {
  width: number;
  height: number;
  x: number;
  y: number;
  fps: number;
  /** File descriptor number; 3 by default. */
  fd?: number;
}

export interface SinkSoundboardInput {
  /** File descriptor number; 5 by default. */
  fd?: number;
  ducking?: boolean;
  duckDb?: number;
}

export interface SinkPreviewEndpoint {
  host: string;
  port: number;
}

export interface SinkCommandOptions {
  media: MediaConfig;
  settings: Settings;
  key: string;
  relay: RelayEndpoint;
  overlayFilters?: string[];
  overlayInput?: SinkOverlayInput;
  soundboardInput?: SinkSoundboardInput;
  /** Overrides the probed encoder (tests, diagnostics). */
  encoder?: VideoEncoder;
  /** When true, reads rawvideo (pipe:0) and s16le PCM (pipe:6) from CompositorEngine. */
  compositor?: boolean;
  /** Local MPEG-TS loopback endpoint fed via ffmpeg tee muxer without re-encoding. */
  previewEndpoint?: SinkPreviewEndpoint;
}

/** Builds the neutral source-normalization video filter chain; CompositorEngine applies video layer geometry. */
export function buildVideoFilters(
  settings: Settings,
  width: number,
  height: number,
  overlayFilters: string[] = [],
): string[] {
  return [
    'setpts=PTS-STARTPTS',
    `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
    `fps=${settings.video.fps}`,
    'format=yuv420p',
    ...overlayFilters,
  ];
}

/** Builds the sink audio filter chain (smooth resample, optional gain/loudnorm/silence detect). */
export function buildAudioFilter(settings: Settings, options?: { compositor?: boolean }): string {
  const audio = settings.audio;
  const filters = [
    'asetpts=PTS-STARTPTS',
    'aresample=async=1000:min_comp=0.01:min_hard_comp=0.2:first_pts=0:osr=48000:osf=fltp:ochl=stereo',
  ];
  if (audio.gain_db !== 0 && !options?.compositor) {
    filters.push(`volume=${audio.gain_db.toFixed(1)}dB`);
  }
  if (audio.normalize === 'loudnorm') {
    // Pure digital silence (anullsrc on PauseScreen) can cause loudnorm to emit
    // NaN frames and abort AAC encoding; a -100 dB DC shift guards against it.
    filters.push(
      'dcshift=0.00001',
      `loudnorm=I=${audio.target_lufs}:TP=-1.5:LRA=11`,
      'aresample=osr=48000:osf=fltp:ochl=stereo',
    );
  } else if (audio.normalize === 'dynaudnorm') {
    filters.push('dynaudnorm=f=25:g=3');
  }
  if (audio.silence_detect) {
    filters.push(`silencedetect=noise=${audio.silence_threshold_db}dB:d=${audio.silence_seconds}`);
  }
  return filters.join(',');
}

export function buildSinkCommand(options: SinkCommandOptions): string[] {
  const { media, settings, relay } = options;
  const [width, height] = settings.video.resolution.split('x').map(Number) as [number, number];
  const fps = settings.video.fps;
  const bitrate = settings.video.video_bitrate;
  const filters = buildVideoFilters(settings, width, height, options.overlayFilters);
  const sinkLogLevel =
    settings.audio.silence_detect &&
    (media.ffmpegLogLevel === 'warning' || media.ffmpegLogLevel === 'error')
      ? 'info'
      : media.ffmpegLogLevel;

  const inputArgs = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    sinkLogLevel,
    '-progress',
    'pipe:1',
    '-nostats',
    '-stats_period',
    '1',
    ...(options.compositor
      ? [
          '-probesize',
          '32768',
          '-analyzeduration',
          '0',
          '-thread_queue_size',
          '256',
          '-f',
          'rawvideo',
          '-pixel_format',
          'yuv420p',
          '-video_size',
          `${width}x${height}`,
          '-framerate',
          String(fps),
          '-i',
          'pipe:0',
          '-probesize',
          '32768',
          '-analyzeduration',
          '0',
          '-thread_queue_size',
          '256',
          '-f',
          's16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-i',
          'pipe:6',
        ]
      : [
          '-fflags',
          '+genpts+discardcorrupt',
          '-err_detect',
          'ignore_err',
          '-thread_queue_size',
          '512',
          '-probesize',
          '256000',
          '-analyzeduration',
          '500000',
          '-f',
          'mpegts',
          '-i',
          playbackUrl(relay),
        ]),
  ];
  // The sink always opens two rawvideo pipes: fd 3 for the chat canvas and
  // fd 4 for the logo. Keep those descriptors stable even when only one of
  // the overlays is active, otherwise ffmpeg would read the logo from fd 3
  // while the logo engine writes to fd 4 (and the sink would stall).
  const overlayInputs: { overlay: SinkOverlayInput; fd: number }[] = [];
  if (options.overlayInput) {
    overlayInputs.push({ overlay: options.overlayInput, fd: options.overlayInput.fd ?? 3 });
  }
  for (const { overlay, fd } of overlayInputs) {
    inputArgs.push(
      '-probesize',
      '32768',
      '-analyzeduration',
      '0',
      '-thread_queue_size',
      '512',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      `${overlay.width}x${overlay.height}`,
      '-framerate',
      String(overlay.fps),
      '-i',
      `pipe:${fd}`,
    );
  }

  const soundboard = options.soundboardInput;
  if (soundboard) {
    inputArgs.push(
      '-probesize',
      '32768',
      '-analyzeduration',
      '0',
      '-thread_queue_size',
      '512',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-i',
      `pipe:${soundboard.fd ?? 5}`,
    );
  }

  // Overlay inputs are blended in order (chat first, logo second) so the logo
  // stays on top. Each input is a rawvideo RGBA pipe.
  // In compositor mode, CompositorEngine applies video.layout and audio.gain_db
  // in memory so neither layout nor gain changes require a sink restart.
  const compositorMode = Boolean(options.compositor);
  const compositorVideoFilters = [...(options.overlayFilters ?? [])];
  const videoBaseFilters = compositorMode
    ? compositorVideoFilters.length > 0
      ? compositorVideoFilters
      : ['null']
    : filters;
  const audioStreamRef = compositorMode ? '1:a' : '0:a:0?';
  const audioFilterInput = compositorMode ? '1:a' : '0:a';
  const overlayInputOffset = compositorMode ? 2 : 1;

  const graphParts: string[] = [];
  if (overlayInputs.length > 0) {
    graphParts.push(`[0:v]${videoBaseFilters.join(',')}[base]`);
    overlayInputs.forEach(({ overlay }, index) => {
      const input = index + overlayInputOffset;
      const isLast = index === overlayInputs.length - 1;
      const source = index === 0 ? 'base' : `stage${index - 1}`;
      const target = isLast ? 'vout' : `stage${index}`;
      const tail = isLast ? ',format=yuv420p[vout]' : `[${target}]`;
      graphParts.push(
        `[${source}][${input}:v]overlay=${overlay.x}:${overlay.y}:` +
          `format=auto:eof_action=repeat:repeatlast=1${tail}`,
      );
    });
  } else if (soundboard) {
    graphParts.push(`[0:v]${videoBaseFilters.join(',')}[vout]`);
  }

  if (soundboard) {
    const boardIdx = overlayInputOffset + overlayInputs.length;
    graphParts.push(`[${audioFilterInput}]${buildAudioFilter(settings, { compositor: compositorMode })}[orig]`);
    graphParts.push(`[${boardIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo[board]`);
    if (soundboard.ducking !== false) {
      const duckDb = soundboard.duckDb ?? -12;
      // Map duck_db (-30..-3) to sidechaincompress ratio (2..8) and sensitive threshold.
      const ratio = Math.max(2, Math.min(8, Math.round(Math.abs(duckDb) / 3)));
      graphParts.push('[board]asplit[key][mix]');
      graphParts.push(`[orig][key]sidechaincompress=threshold=0.015:ratio=${ratio}:attack=5:release=300[ducked]`);
      graphParts.push(
        '[ducked][mix]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95:attack=5:release=50[aout]',
      );
    } else {
      graphParts.push(
        '[orig][board]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95:attack=5:release=50[aout]',
      );
    }
  }

  const videoArgs =
    soundboard
      ? ['-map', '[vout]', '-map', '[aout]', '-filter_complex', graphParts.join(';')]
      : overlayInputs.length > 0
        ? ['-map', '[vout]', '-map', audioStreamRef, '-filter_complex', graphParts.join(';')]
        : compositorMode
          ? [
              '-map',
              '0:v',
              '-map',
              '1:a',
              ...(compositorVideoFilters.length > 0
                ? ['-vf', compositorVideoFilters.join(',')]
                : []),
            ]
          : ['-map', '0:v:0?', '-map', '0:a:0?', '-vf', filters.join(',')];

  const sharedEncodeArgs = [
    ...videoArgs,
    '-fps_mode',
    'cfr',
    ...buildVideoEncoderArgs(options.encoder ?? currentVideoEncoder(), {
      bitrateKbps: bitrate,
      fps,
      preset: settings.video.preset,
      tune: settings.video.tune === 'off' ? undefined : (settings.video.tune ?? 'zerolatency'),
      filler: true,
      profile: 'high',
      level: '4.0',
      keyframeLimits: true,
      // Give compositor 1.5x VBV headroom so 2s IDR frames don't choke with filler CBR.
      bufsizeKbps: compositorMode ? Math.round(bitrate * 1.5) : bitrate,
    }),
    '-force_key_frames',
    'expr:gte(t,n_forced*2)',
    ...(soundboard ? [] : ['-af', buildAudioFilter(settings, { compositor: compositorMode })]),
    '-c:a',
    'aac',
    '-profile:a',
    'aac_low',
    '-b:a',
    `${settings.video.audio_bitrate}k`,
    '-ar',
    '48000',
    '-ac',
    '2',
  ];

  const urls = youtubeUrls(media, options.key, effectiveYoutubeRtmpUrl(media, settings));
  const rwTimeoutUs = settings.sink.rw_timeout_seconds * 1_000_000;

  if (options.previewEndpoint) {
    const previewUrl = `tcp://${options.previewEndpoint.host}:${options.previewEndpoint.port}?tcp_nodelay=1`;
    const slaves = [
      ...urls.map((url) => {
        const rtmpOpts = /^rtmps?:\/\//i.test(url)
          ? `:tcp_nodelay=1:rw_timeout=${rwTimeoutUs}`
          : '';
        return `[f=flv:flvflags=no_duration_filesize${rtmpOpts}:onfail=abort]${url}`;
      }),
      `[f=mpegts:mpegts_flags=+resend_headers:bsfs/v=dump_extra:onfail=ignore]${previewUrl}`,
    ];
    return [
      ...inputArgs,
      ...sharedEncodeArgs,
      '-flags',
      '+global_header',
      '-avoid_negative_ts',
      'make_zero',
      '-max_interleave_delta',
      '0',
      '-flush_packets',
      '1',
      '-max_muxing_queue_size',
      '1024',
      '-f',
      'tee',
      slaves.join('|'),
    ];
  }

  // Output options must be repeated for every output URL (primary + backup),
  // otherwise ffmpeg cannot infer the FLV muxer for the second output.
  const outputArgs = [
    ...sharedEncodeArgs,
    '-bsf:a',
    'aac_adtstoasc',
    '-avoid_negative_ts',
    'make_zero',
    // 0 statt 500000: Der Puffer des interleavenden Muxers verursacht bei
    // Live-MPEG-TS mit leicht versetzt eintreffendem Audio (TikTok liefert
    // Audio ~60 ms vor Video) in ffmpeg 8 "Packets poorly interleaved,
    // failed to avoid negative timestamp" und beendet den Sink. Ohne
    // Interleaving-Puffer schreibt der FLV-Muxer die Pakete in
    // Encoder-Reihenfolge (beide Streams sind CFR), was das Problem
    // vermeidet. ffmpeg empfiehlt diesen Wert selbst in der Fehlermeldung.
    '-max_interleave_delta',
    '0',
    '-flush_packets',
    '1',
    '-f',
    'flv',
    '-flvflags',
    'no_duration_filesize',
    '-max_muxing_queue_size',
    '1024',
  ];

  const args = [...inputArgs];
  for (const url of urls) {
    args.push(...outputArgs);
    if (/^rtmps?:\/\//i.test(url)) {
      args.push('-tcp_nodelay', '1', '-rw_timeout', `${rwTimeoutUs}`);
    }
    args.push(url);
  }
  return args;
}

export interface PauseCommandOptions {
  media: MediaConfig;
  settings: Settings;
  relay: RelayEndpoint;
  text: string;
  subtext: string;
  fontFile?: string | null;
  timestampOffset?: number;
  background?: string;
  textColor?: string;
  color?: string;
  fit?: 'cover' | 'contain' | 'stretch';
  /** Overrides the probed encoder (tests, diagnostics). */
  encoder?: VideoEncoder;
  /** When set, additionally emits decoded rawvideo/s16le to the OBS-style compositor. */
  compositor?: CompositorEndpoint;
}

function escapeDrawtext(value: string): string {
  return value
    .replace(/\\/g, '\\\\\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function pauseBackgroundKind(background: string): 'video' | 'animated' | 'image' | 'other' {
  const path = background.split('?')[0]!.toLowerCase();
  if (/\.(mp4|webm|mov|mkv|m4v)$/.test(path)) return 'video';
  if (/\.(gif|webp)$/.test(path)) return 'animated';
  if (/\.(png|jpe?g|bmp|avif)$/.test(path)) return 'image';
  return 'other';
}

export interface SlateFilterOptions {
  settings: Settings;
  background?: string;
  text: string;
  subtext: string;
  fontFile?: string | null;
  textColor?: string;
  color?: string;
  fit?: 'cover' | 'contain' | 'stretch';
}

/** Scale/fit filters plus the centered pause/startup drawtext block. */
export function buildSlateFilters(options: SlateFilterOptions): string[] {
  const [width, height] = options.settings.video.resolution
    .split('x')
    .map(Number) as [number, number];
  const fps = options.settings.video.fps;
  const background = options.background?.trim() ?? '';
  const textColor = options.textColor?.trim() || 'white';
  const slateColor = options.color?.trim() || options.settings.pause.color;
  const filters: string[] = [];

  if (background) {
    const fit = options.fit === 'contain' || options.fit === 'stretch' ? options.fit : 'cover';
    if (fit === 'cover') {
      filters.push(
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        `crop=${width}:${height}`,
      );
    } else if (fit === 'stretch') {
      filters.push(`scale=${width}:${height}`);
    } else {
      filters.push(
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${slateColor}`,
      );
    }
    filters.push('setsar=1', `fps=${fps}`);
  }

  // These bundled templates already carry their own title. Neutral slates and
  // user-supplied assets keep the configured text layers in preview and playout.
  const preset = /\/web\/dist\/slates\/relay-(?:pause|startup)-[a-z]+-\d+x\d+\.(?:png|mp4)$/;
  if (preset.test(background)) return filters;

  if (options.fontFile && options.text.trim()) {
    filters.push(
      `drawtext=fontfile='${options.fontFile}':text='${escapeDrawtext(options.text)}':` +
        `fontsize=${Math.round(width / 14)}:fontcolor=${escapeDrawtext(textColor)}:x=(w-tw)/2:y=(h-th)/2-40`,
    );
  }
  if (options.fontFile && options.subtext.trim()) {
    filters.push(
      `drawtext=fontfile='${options.fontFile}':text='${escapeDrawtext(options.subtext)}':` +
        `fontsize=${Math.round(width / 30)}:fontcolor=${escapeDrawtext(textColor)}:alpha=0.7:x=(w-tw)/2:y=(h-th)/2+60`,
    );
  }

  return filters;
}

export function buildPausePreviewArgs(
  options: SlateFilterOptions & { media: MediaConfig; output: string },
): string[] {
  const [width, height] = options.settings.video.resolution
    .split('x')
    .map(Number) as [number, number];
  const background = options.background?.trim() ?? '';
  const slateColor = options.color?.trim() || options.settings.pause.color;
  const filters = buildSlateFilters(options);
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    options.media.ffmpegLogLevel,
    '-y',
  ];
  if (background) {
    const kind = pauseBackgroundKind(background);
    if (kind === 'video' || kind === 'animated') {
      args.push('-ss', '0', '-i', background);
    } else {
      args.push('-i', background);
    }
  } else {
    args.push('-f', 'lavfi', '-i', `color=c=${slateColor}:s=${width}x${height}:d=1`);
  }
  args.push('-frames:v', '1', '-an');
  if (filters.length > 0) args.push('-vf', filters.join(','));
  args.push('-f', 'image2', options.output);
  return args;
}

export function buildPauseCommand(options: PauseCommandOptions): string[] {
  const { media, settings, relay } = options;
  const [width, height] = settings.video.resolution.split('x').map(Number) as [number, number];
  const fps = settings.video.fps;
  const bitrate = settings.video.video_bitrate;
  const background = options.background?.trim() ?? '';
  const kind = background ? pauseBackgroundKind(background) : 'none';
  const slateColor = options.color?.trim() || settings.pause.color;
  const filters = buildSlateFilters(options);

  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    media.ffmpegLogLevel,
  ];

  if (background) {
    if (kind === 'video') {
      args.push('-stream_loop', '-1', '-re', '-i', background);
    } else if (kind === 'animated') {
      args.push('-stream_loop', '-1', '-re', '-i', background);
    } else {
      args.push('-loop', '1', '-re', '-i', background);
    }
    args.push('-re', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  } else {
    args.push(
      '-re',
      '-f',
      'lavfi',
      '-i',
      `color=c=${slateColor}:s=${width}x${height}:r=${fps}`,
      '-re',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=48000',
    );
  }

  args.push('-map', '0:v:0', '-map', '1:a:0');

  if (filters.length > 0) args.push('-vf', filters.join(','));
  args.push(
    ...buildVideoEncoderArgs(options.encoder ?? currentVideoEncoder(), {
      bitrateKbps: bitrate,
      fps,
      preset: 'veryfast',
      tune: !background || kind === 'image' ? 'stillimage' : undefined,
      keyframeLimits: true,
    }),
    '-c:a',
    'aac',
    '-profile:a',
    'aac_low',
    '-b:a',
    `${settings.video.audio_bitrate}k`,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-f',
    'mpegts',
    '-mpegts_flags',
    '+resend_headers',
    '-flush_packets',
    '1',
    '-muxdelay',
    '0',
  );
  if (options.timestampOffset && options.timestampOffset > 0) {
    args.push('-output_ts_offset', options.timestampOffset.toFixed(3));
  }
  args.push(ingestUrl(relay));
  if (options.compositor) {
    args.push(
      '-map',
      '0:v:0',
      ...(filters.length > 0 ? ['-vf', filters.join(',')] : []),
      '-f',
      'rawvideo',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      compositorVideoUrl(options.compositor),
      '-map',
      '1:a:0',
      '-f',
      's16le',
      '-ar',
      '48000',
      '-ac',
      '2',
      compositorAudioUrl(options.compositor),
    );
  }
  return args;
}

export function targetBitrateKbps(settings: Settings): number {
  return settings.video.video_bitrate;
}

export function stateLabel(state: StreamState): string {
  return {
    idle: 'Bereit',
    starting: 'Startet',
    live: 'Live',
    reconnecting: 'Neuverbindung',
    paused: 'Pause',
    stopping: 'Stoppt',
    error: 'Fehler',
  }[state];
}
