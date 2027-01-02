import type { Logger } from 'pino';
import type { SoundboardSettings } from '../config/schema.js';
import { SoundQueueFullError } from './types.js';
import type { SoundboardStore } from './store.js';
import type {
  MusicLoopMode,
  SoundboardState,
  SoundEntry,
  SoundPlayingEntry,
  SoundStopScope,
} from './types.js';

export const SOUNDBOARD_SAMPLE_RATE = 48_000;
export const SOUNDBOARD_CHANNELS = 2;
export const SOUNDBOARD_BYTES_PER_SAMPLE = 2;
export const SOUNDBOARD_FRAME_MS = 20;
export const SOUNDBOARD_FRAME_SAMPLES = (SOUNDBOARD_SAMPLE_RATE * SOUNDBOARD_FRAME_MS) / 1000; // 960 stereo frames
export const SOUNDBOARD_FRAME_BYTES =
  SOUNDBOARD_FRAME_SAMPLES * SOUNDBOARD_CHANNELS * SOUNDBOARD_BYTES_PER_SAMPLE; // 3840 bytes

const FADE_SAMPLES = (SOUNDBOARD_SAMPLE_RATE * 10) / 1000; // 10 ms fade
const CROSSFADE_SAMPLES = (SOUNDBOARD_SAMPLE_RATE * 300) / 1000; // 300 ms music crossfade
const SILENCE_FRAME = Buffer.alloc(SOUNDBOARD_FRAME_BYTES);

interface ActiveSlot {
  entry: SoundEntry;
  pcm: Buffer;
  byteOffset: number;
  startedAt: string;
  gainOverrideDb?: number;
  fadeInRemaining: number;
  fadeOutTotal: number;
  fadeOutRemaining: number;
  stopping: boolean;
  onFinish?: (completed: boolean) => void;
}

type PlayOptions = { gain_db?: number; target?: 'sfx' | 'music' };

const MAX_QUEUED_SFX = 10;

interface QueuedSfx {
  id: string;
  signal: AbortSignal;
  loading?: boolean;
  pcm?: Buffer;
  playing?: boolean;
  onStart?: () => void;
  onFinish: (completed: boolean, error?: unknown) => void;
}

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Real-time 48kHz stereo s16le PCM mixer feeding ffmpeg pipe:5.
 * Continuously emits 20 ms frames (silence when idle) with backpressure protection.
 */
export class SoundboardEngine {
  private readonly store: SoundboardStore;
  private readonly logger: Logger;
  private settings: SoundboardSettings;
  private readonly onStateChange?: (state: SoundboardState) => void;
  private readonly onPadPlay?: (id: string) => void;

  private sfxSlots: ActiveSlot[] = [];
  private readonly sfxQueue: QueuedSfx[] = [];
  private sfxQueueLifetime = new AbortController();
  private musicSlot: ActiveSlot | null = null;
  private musicCrossfadeOut: ActiveSlot | null = null;
  private musicPaused = false;
  private musicLoop: MusicLoopMode = 'all';

  private stream: NodeJS.WritableStream | null = null;
  private timer: NodeJS.Timeout | null = null;
  private backpressured = false;
  private backpressureSince = 0;
  private nextTickAt = 0;
  private readonly mixBuffer = new Float32Array(SOUNDBOARD_FRAME_SAMPLES * SOUNDBOARD_CHANNELS);
  private readonly outPool: Buffer[] = [];

  constructor(options: {
    store: SoundboardStore;
    settings: SoundboardSettings;
    logger: Logger;
    onStateChange?: (state: SoundboardState) => void;
    onPadPlay?: (id: string) => void;
  }) {
    this.store = options.store;
    this.settings = { ...options.settings };
    this.logger = options.logger;
    this.onStateChange = options.onStateChange;
    this.onPadPlay = options.onPadPlay;
  }

  updateSettings(settings: SoundboardSettings): void {
    this.settings = { ...settings };
    this.store.setCacheMb(settings.cache_mb);
    this.emitState();
  }

  get attached(): boolean {
    return this.stream !== null;
  }

  attach(stream: NodeJS.WritableStream): void {
    this.detach();
    this.stream = stream;
    this.backpressured = false;
    this.backpressureSince = 0;
    this.nextTickAt = Math.floor(performance.now());

    const onDrain = () => {
      if (this.stream !== stream) return;
      this.backpressured = false;
      this.tick();
    };
    const onClose = () => {
      if (this.stream === stream) this.detach();
    };
    stream.on('drain', onDrain);
    stream.on('close', onClose);
    stream.on('error', onClose);

    this.tick();
    this.timer = setInterval(() => {
      this.tick();
    }, SOUNDBOARD_FRAME_MS);
    this.timer.unref?.();
    this.emitState();
  }

  detach(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stream = null;
    this.cancelSfxQueue();
    this.backpressured = false;
    this.emitState();
  }

  async play(id: string, options?: PlayOptions): Promise<SoundEntry> {
    const pcm = await this.store.getPcm(id);
    return this.startSound(id, pcm, options);
  }

  /** Acknowledge admission separately from settlement on the final mixed frame. */
  async enqueueSfx(id: string, signal?: AbortSignal, onAccepted?: (ahead: number) => void): Promise<void> {
    if (!this.stream) throw new Error('Soundboard ist nicht aktiv.');
    if (!this.store.get(id)) throw new Error(`Sound "${id}" nicht gefunden`);
    if (this.sfxQueue.length >= MAX_QUEUED_SFX) throw new SoundQueueFullError();
    const lifetime = this.sfxQueueLifetime.signal;
    const queuedSignal = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    queuedSignal.throwIfAborted();
    const ahead = this.sfxQueue.length;
    return new Promise<void>((resolve, reject) => {
      const notify = () => {
        try {
          onAccepted?.(ahead);
        } catch (err) {
          this.logger.warn({ err, id }, 'Sound-Bestätigung fehlgeschlagen');
        }
      };
      const entry: QueuedSfx = {
        id,
        signal: queuedSignal,
        onStart: ahead === 0 ? notify : undefined,
        onFinish: (completed, error) => {
          const index = this.sfxQueue.indexOf(entry);
          if (index < 0) return;
          queuedSignal.removeEventListener('abort', onAbort);
          this.sfxQueue.splice(index, 1);
          if (completed) resolve();
          else reject(error ?? new Error('Sound-Wiedergabe abgebrochen.'));
          // mixFrame replaces the slot array before the next sound may start.
          queueMicrotask(() => this.advanceSfxQueue());
        },
      };
      const onAbort = () => {
        this.sfxSlots = this.sfxSlots.filter((slot) => slot.onFinish !== entry.onFinish);
        entry.onFinish(false);
        if (entry.playing) this.emitState();
      };
      queuedSignal.addEventListener('abort', onAbort, { once: true });
      this.sfxQueue.push(entry);
      if (ahead) notify();
      this.advanceSfxQueue();
    });
  }

  /** Decode at most one waiting clip while its predecessor plays. */
  private advanceSfxQueue(): void {
    const head = this.sfxQueue[0];
    const next = head?.playing ? this.sfxQueue[1] : head;
    if (!next || next.loading || next.signal.aborted) return;
    if (!next.pcm) {
      next.loading = true;
      void this.store.getPcm(next.id).then((pcm) => {
        if (next.signal.aborted) return;
        if (pcm.byteLength < SOUNDBOARD_CHANNELS * SOUNDBOARD_BYTES_PER_SAMPLE) {
          next.onFinish(false, new Error('Sound enthält keine Audiodaten.'));
          return;
        }
        next.loading = false;
        next.pcm = pcm;
        this.advanceSfxQueue();
      }, (err) => next.onFinish(false, err));
      return;
    }
    if (next !== head) return;
    try {
      head.playing = true;
      this.startSound(head.id, next.pcm, { target: 'sfx' }, head.onFinish);
      if (!head.signal.aborted) head.onStart?.();
    } catch (err) {
      this.sfxSlots = this.sfxSlots.filter((slot) => slot.onFinish !== head.onFinish);
      head.onFinish(false, err);
      return;
    }
    this.advanceSfxQueue();
  }

  private cancelSfxQueue(): void {
    this.sfxQueueLifetime.abort();
    this.sfxQueueLifetime = new AbortController();
  }

  private startSound(id: string, pcm: Buffer, options?: PlayOptions, onFinish?: ActiveSlot['onFinish']): SoundEntry {
    const entry = this.store.get(id);
    if (!entry) throw new Error(`Sound "${id}" nicht gefunden`);
    const target = options?.target ?? entry.kind;

    if (target === 'music') {
      if (this.musicSlot && !this.musicPaused) {
        this.musicSlot.stopping = true;
        this.musicSlot.fadeOutTotal = CROSSFADE_SAMPLES;
        this.musicSlot.fadeOutRemaining = CROSSFADE_SAMPLES;
        this.musicCrossfadeOut = this.musicSlot;
      }
      this.musicSlot = {
        entry,
        pcm,
        byteOffset: 0,
        startedAt: new Date().toISOString(),
        gainOverrideDb: options?.gain_db,
        fadeInRemaining: this.musicCrossfadeOut ? CROSSFADE_SAMPLES : FADE_SAMPLES,
        fadeOutTotal: FADE_SAMPLES,
        fadeOutRemaining: FADE_SAMPLES,
        stopping: false,
      };
      this.musicPaused = false;
    } else {
      while (this.sfxSlots.length >= this.settings.max_concurrent) {
        this.sfxSlots.shift()?.onFinish?.(false);
      }
      this.sfxSlots.push({
        entry,
        pcm,
        byteOffset: 0,
        startedAt: new Date().toISOString(),
        gainOverrideDb: options?.gain_db,
        fadeInRemaining: FADE_SAMPLES,
        fadeOutTotal: FADE_SAMPLES,
        fadeOutRemaining: FADE_SAMPLES,
        stopping: false,
        onFinish,
      });
    }
    this.emitState();
    this.onPadPlay?.(id);
    return entry;
  }

  stop(scope: SoundStopScope = 'all'): void {
    let changed = false;
    if (scope === 'sfx' || scope === 'all') {
      this.cancelSfxQueue();
      for (const slot of this.sfxSlots) {
        if (!slot.stopping) {
          slot.stopping = true;
          slot.fadeOutTotal = FADE_SAMPLES;
          slot.fadeOutRemaining = FADE_SAMPLES;
          changed = true;
        }
      }
    }
    if ((scope === 'music' || scope === 'all') && this.musicSlot) {
      this.musicSlot.stopping = true;
      this.musicSlot.fadeOutTotal = FADE_SAMPLES;
      this.musicSlot.fadeOutRemaining = FADE_SAMPLES;
      this.musicCrossfadeOut = this.musicSlot;
      this.musicSlot = null;
      this.musicPaused = false;
      changed = true;
    }
    if (changed) this.emitState();
  }

  async nextMusic(): Promise<SoundEntry | null> {
    const tracks = this.store.list().filter((s) => s.kind === 'music');
    if (tracks.length === 0) return null;
    const currentId = this.musicSlot?.entry.id;
    const idx = currentId ? tracks.findIndex((t) => t.id === currentId) : -1;
    const nextTrack = tracks[(idx + 1) % tracks.length]!;
    return this.play(nextTrack.id, { target: 'music' });
  }

  toggleMusicPause(paused?: boolean): boolean {
    if (!this.musicSlot) return false;
    this.musicPaused = paused ?? !this.musicPaused;
    this.emitState();
    return this.musicPaused;
  }

  setMusicLoop(mode: MusicLoopMode): void {
    this.musicLoop = mode;
    this.emitState();
  }

  setVolume(patch: {
    master_gain_db?: number;
    sfx_gain_db?: number;
    music_gain_db?: number;
  }): void {
    if (patch.master_gain_db !== undefined) {
      this.settings.master_gain_db = Math.max(-40, Math.min(12, patch.master_gain_db));
    }
    if (patch.sfx_gain_db !== undefined) {
      this.settings.sfx_gain_db = Math.max(-40, Math.min(12, patch.sfx_gain_db));
    }
    if (patch.music_gain_db !== undefined) {
      this.settings.music_gain_db = Math.max(-40, Math.min(12, patch.music_gain_db));
    }
    this.emitState();
  }

  onSoundsChanged(): void {
    const existingIds = new Set(this.store.list().map((s) => s.id));
    let changed = false;
    for (const slot of this.sfxSlots) {
      if (!existingIds.has(slot.entry.id)) {
        slot.stopping = true;
        changed = true;
      }
    }
    if (this.musicSlot && !existingIds.has(this.musicSlot.entry.id)) {
      this.musicSlot = null;
      this.musicPaused = false;
      changed = true;
    }
    if (changed) this.emitState();
    else this.onStateChange?.(this.getState());
  }

  getState(): SoundboardState {
    const playing: SoundPlayingEntry[] = this.sfxSlots
      .filter((s) => !s.stopping)
      .map((s) => ({
        id: s.entry.id,
        name: s.entry.name,
        kind: s.entry.kind,
        started_at: s.startedAt,
        position: Math.round((s.byteOffset / (SOUNDBOARD_SAMPLE_RATE * 4)) * 100) / 100,
        duration: s.entry.duration,
      }));

    const music = this.musicSlot
      ? {
          id: this.musicSlot.entry.id,
          name: this.musicSlot.entry.name,
          paused: this.musicPaused,
          loop: this.musicLoop,
          position:
            Math.round((this.musicSlot.byteOffset / (SOUNDBOARD_SAMPLE_RATE * 4)) * 100) / 100,
          duration: this.musicSlot.entry.duration,
        }
      : null;

    return {
      enabled: this.settings.enabled,
      attached: this.attached,
      playing,
      music,
      master_gain_db: this.settings.master_gain_db,
      sfx_gain_db: this.settings.sfx_gain_db,
      music_gain_db: this.settings.music_gain_db,
      ducking: this.settings.ducking,
      duck_db: this.settings.duck_db,
      sounds: this.store.list(),
    };
  }

  /** Mixes one 20ms PCM frame (exposed publicly for deterministic unit testing). */
  mixFrame(): Buffer {
    const hasMusic = Boolean(this.musicSlot && !this.musicPaused);
    if (this.sfxSlots.length === 0 && !hasMusic && !this.musicCrossfadeOut) {
      return SILENCE_FRAME;
    }

    const mix = this.mixBuffer;
    mix.fill(0);
    const masterLinear = dbToLinear(this.settings.master_gain_db);
    const sfxCatLinear = dbToLinear(this.settings.sfx_gain_db);
    const musicCatLinear = dbToLinear(this.settings.music_gain_db);

    let stateChanged = false;

    const nextSfx: ActiveSlot[] = [];
    for (const slot of this.sfxSlots) {
      const gain = masterLinear * sfxCatLinear * dbToLinear(slot.gainOverrideDb ?? slot.entry.gain_db);
      const finished = this.mixSlotInto(slot, mix, gain);
      if (finished) {
        slot.onFinish?.(!slot.stopping);
        stateChanged = true;
      } else {
        nextSfx.push(slot);
      }
    }
    this.sfxSlots = nextSfx;

    if (this.musicCrossfadeOut) {
      const gain =
        masterLinear *
        musicCatLinear *
        dbToLinear(this.musicCrossfadeOut.gainOverrideDb ?? this.musicCrossfadeOut.entry.gain_db);
      if (this.mixSlotInto(this.musicCrossfadeOut, mix, gain)) {
        this.musicCrossfadeOut = null;
      }
    }

    if (this.musicSlot && !this.musicPaused) {
      const gain =
        masterLinear *
        musicCatLinear *
        dbToLinear(this.musicSlot.gainOverrideDb ?? this.musicSlot.entry.gain_db);
      const finished = this.mixSlotInto(this.musicSlot, mix, gain);
      if (finished) {
        this.handleMusicFinished();
        stateChanged = true;
      }
    }

    const out = this.outPool.pop() ?? Buffer.allocUnsafe(SOUNDBOARD_FRAME_BYTES);
    for (let i = 0; i < mix.length; i += 1) {
      // Soft limiter / clamp to Int16 range to prevent harsh digital clipping.
      let sample = mix[i]!;
      if (sample > 32767) sample = 32767;
      else if (sample < -32768) sample = -32768;
      out.writeInt16LE(sample | 0, i * 2);
    }

    if (stateChanged) this.emitState();
    return out;
  }

  private mixSlotInto(slot: ActiveSlot, mix: Float32Array, gain: number): boolean {
    const totalBytes = slot.pcm.byteLength;
    for (let s = 0; s < SOUNDBOARD_FRAME_SAMPLES; s += 1) {
      if (slot.byteOffset + 4 > totalBytes) {
        return true;
      }
      let env = 1;
      if (slot.fadeInRemaining > 0) {
        const totalFade = slot.entry.kind === 'music' && this.musicCrossfadeOut ? CROSSFADE_SAMPLES : FADE_SAMPLES;
        env *= 1 - slot.fadeInRemaining / Math.max(1, totalFade);
        slot.fadeInRemaining -= 1;
      }
      if (slot.stopping) {
        if (slot.fadeOutRemaining <= 0) return true;
        env *= slot.fadeOutRemaining / Math.max(1, slot.fadeOutTotal);
        slot.fadeOutRemaining -= 1;
      }

      const l = slot.pcm.readInt16LE(slot.byteOffset);
      const r = slot.pcm.readInt16LE(slot.byteOffset + 2);
      const idx = s * 2;
      mix[idx] = mix[idx]! + l * gain * env;
      mix[idx + 1] = mix[idx + 1]! + r * gain * env;
      slot.byteOffset += 4;
    }
    return slot.byteOffset >= totalBytes || (slot.stopping && slot.fadeOutRemaining <= 0);
  }

  private handleMusicFinished(): void {
    const finished = this.musicSlot;
    this.musicSlot = null;
    if (!finished) return;
    if (this.musicLoop === 'one') {
      void this.play(finished.entry.id, { target: 'music' }).catch((err) => {
        this.logger.warn({ err: String(err) }, 'Musik-Loop fehlgeschlagen');
      });
    } else if (this.musicLoop === 'all') {
      void this.nextMusic().catch((err) => {
        this.logger.warn({ err: String(err) }, 'Nächster Musiktitel fehlgeschlagen');
      });
    }
  }

  private tick(): void {
    const stream = this.stream;
    if (!stream) return;

    const now = Math.floor(performance.now());
    if (this.backpressured) {
      if (now - this.backpressureSince < 4_000) return;
      // Resync after prolonged backpressure instead of blocking the event loop.
      this.backpressured = false;
      this.nextTickAt = now;
    }

    // Catch up smoothly (bounded) so transient timer jitter or drain pauses stay sample-aligned.
    let frames = 0;
    while (this.nextTickAt <= now && frames < 5) {
      const frame = this.mixFrame();
      const ok =
        frame === SILENCE_FRAME
          ? stream.write(frame)
          : stream.write(frame, () => {
              if (this.outPool.length < 16) this.outPool.push(frame);
            });
      this.nextTickAt += SOUNDBOARD_FRAME_MS;
      frames += 1;
      if (!ok) {
        this.backpressured = true;
        this.backpressureSince = now;
        break;
      }
    }
    if (now - this.nextTickAt > 2_000) {
      this.nextTickAt = now;
    }
  }

  private emitState(): void {
    this.onStateChange?.(this.getState());
  }
}
