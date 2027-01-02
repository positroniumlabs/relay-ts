import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Logger } from 'pino';
import type { MediaConfig } from '../config/loader.js';
import type { Settings, PauseSituationKey } from '../config/schema.js';
import {
  buildPauseCommand,
  type CompositorEndpoint,
  type RelayEndpoint,
} from '../source/ffmpeg.js';
import { ensureDir } from '../../utils/fs.js';
import { resolveFont } from './drawtext.js';
import { COBALT } from './slate-art.js';
import { renderSlatePng } from './slate-renderer.js';
import { ManagedProcess } from '../../utils/process.js';

export type PauseSituation = PauseSituationKey | 'default';

export interface ResolvedSlateConfig {
  text: string;
  subtext: string;
  color: string;
  background: string;
  font: string;
  text_color: string;
  fit: 'cover' | 'contain' | 'stretch';
  badge?: string;
  accentColor?: string;
}

const SITUATION_META: Record<PauseSituationKey, { badge: string; accentColor: string }> = {
  disconnect: { badge: 'VERBINDUNG UNTERBROCHEN', accentColor: '#ef4444' },
  offline: { badge: 'STREAMER OFFLINE', accentColor: '#38bdf8' },
  manual: { badge: 'PAUSE', accentColor: COBALT },
};

export function resolveSlateConfig(
  settings: Settings,
  screen: 'pause' | 'startup' = 'pause',
  situation: PauseSituation = 'default',
  draft: Partial<Pick<ResolvedSlateConfig, 'text' | 'subtext' | 'color' | 'background' | 'font' | 'text_color' | 'fit'>> = {},
): ResolvedSlateConfig {
  if (screen === 'startup') {
    const base = settings.startup;
    return {
      text: draft.text ?? base.text,
      subtext: draft.subtext ?? base.subtext,
      color: draft.color ?? base.color,
      background: (draft.background ?? base.background).trim(),
      font: (draft.font ?? base.font).trim(),
      text_color: (draft.text_color ?? base.text_color).trim() || 'white',
      fit: draft.fit ?? base.fit,
      badge: 'STREAM STARTET',
      accentColor: COBALT,
    };
  }

  const pause = settings.pause;
  const sit = situation !== 'default' ? pause.situations?.[situation] : undefined;
  const meta = situation !== 'default' ? SITUATION_META[situation] : undefined;

  const defaultBg =
    situation === 'disconnect'
      ? (sit?.background?.trim() || pause.disconnect_asset?.trim() || pause.background.trim())
      : (sit?.background?.trim() || pause.background.trim());

  const background =
    draft.background !== undefined
      ? draft.background.trim() ||
        (situation !== 'default' ? pause.background.trim() : '')
      : defaultBg;

  return {
    text: draft.text ?? (sit ? sit.text : pause.text),
    subtext: draft.subtext ?? (sit ? sit.subtext : pause.subtext),
    color: (draft.color?.trim() || sit?.color?.trim() || pause.color),
    background,
    font: (draft.font ?? pause.font).trim(),
    text_color: (draft.text_color?.trim() || sit?.text_color?.trim() || pause.text_color) || 'white',
    fit: draft.fit ?? sit?.fit ?? pause.fit,
    badge: meta?.badge ?? 'PAUSE',
    accentColor: meta?.accentColor ?? COBALT,
  };
}

export interface PauseScreenOptions {
  media: MediaConfig;
  settings: Settings;
  relay: RelayEndpoint;
  compositor?: CompositorEndpoint;
  logger: Logger;
  overlaysDir: string;
  fontFile?: string | null;
  screen?: 'pause' | 'startup';
  redact?: (text: string) => string;
  onProducerStart?: () => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

const ANIMATED_SVG = /<(animate|animateTransform|animateMotion|set)\b|@keyframes|animation\s*:/i;

/** Replaces the TikTok source with a static slate while the sink keeps running. */
export class PauseScreen {
  private options: PauseScreenOptions;
  private process?: ManagedProcess;
  private stopping = false;
  private currentSituation: PauseSituation | null = null;
  private currentBackgroundOverride?: string;

  constructor(options: PauseScreenOptions) {
    this.options = options;
  }

  get running(): boolean {
    return this.process?.running ?? false;
  }

  get pid(): number | null {
    return this.process?.pid ?? null;
  }

  get situation(): PauseSituation | null {
    return this.currentSituation;
  }

  updateSettings(settings: Settings): void {
    this.options.settings = settings;
  }

  async start(
    text?: string,
    subtext?: string,
    timestampOffset = 0,
    backgroundOverride?: string,
    situation: PauseSituation = 'default',
  ): Promise<void> {
    if (this.process?.running) {
      const sameSituation =
        this.currentSituation === situation &&
        this.currentBackgroundOverride === backgroundOverride;
      if (sameSituation) return;
      await this.stop();
    }
    this.stopping = false;
    this.currentSituation = situation;
    this.currentBackgroundOverride = backgroundOverride;
    const screen = this.options.screen ?? 'pause';
    const config = resolveSlateConfig(this.options.settings, screen, situation);
    const rawBg = backgroundOverride || config.background;
    let background = await this.resolveBackground(rawBg);
    let slateText = text ?? config.text;
    let slateSubtext = subtext ?? config.subtext;

    if (!background) {
      const [width, height] = this.options.settings.video.resolution
        .split('x')
        .map(Number) as [number, number];
      const png = renderSlatePng({
        screen,
        width,
        height,
        text: slateText,
        subtext: slateSubtext,
        color: config.color,
        textColor: config.text_color,
        badge: config.badge,
        accentColor: config.accentColor,
        layoutMode: this.options.settings.overlays.chat.layout_mode,
      });
      ensureDir(this.options.overlaysDir);
      const slatePath = join(
        this.options.overlaysDir,
        `${screen}-${situation}-slate.png`,
      );
      writeFileSync(slatePath, png, { mode: 0o600 });
      background = slatePath;
      slateText = '';
      slateSubtext = '';
    }

    const fontFile = resolveFont(config.font) ?? this.options.fontFile;
    const args = buildPauseCommand({
      media: this.options.media,
      settings: this.options.settings,
      relay: this.options.relay,
      compositor: this.options.compositor,
      text: slateText,
      subtext: slateSubtext,
      fontFile,
      timestampOffset,
      background,
      textColor: config.text_color,
      color: config.color,
      fit: config.fit,
    });
    const process = new ManagedProcess({
      name: 'pause-screen',
      command: this.options.media.ffmpegBin,
      args,
      logger: this.options.logger,
      redact: this.options.redact,
      onExit: (code, signal) => {
        if (this.stopping) {
          this.options.logger.debug({ code, signal }, 'Pausenscreen gestoppt');
          return;
        }
        this.options.logger.warn({ code, signal }, 'Pausenscreen beendet');
        this.options.onExit?.(code, signal);
      },
    });
    this.process = process;
    this.options.onProducerStart?.();
    process.start();
    this.options.logger.info(
      { background: Boolean(background), situation },
      'Pausenscreen gestartet',
    );
  }

  async stop(): Promise<void> {
    const process = this.process;
    this.process = undefined;
    this.currentSituation = null;
    this.currentBackgroundOverride = undefined;
    if (process) {
      this.stopping = true;
      try {
        await process.stop();
      } finally {
        this.stopping = false;
      }
    }
  }

  private async resolveBackground(raw: string): Promise<string | undefined> {
    return resolveSlateBackground(raw, this.options);
  }
}

export interface SlateBackgroundOptions {
  overlaysDir: string;
  logger: Logger;
}

/**
 * ffmpeg in this image has no SVG decoder. Static SVGs are rasterized once
 * with Skia; animated SVGs fall back to their first frame (use WebM/GIF for
 * actual animation).
 */
export async function resolveSlateBackground(
  raw: string,
  options: SlateBackgroundOptions,
): Promise<string | undefined> {
  const value = raw?.trim();
  if (!value) return undefined;
  const clean = value.split('?')[0]!.toLowerCase();
  if (!clean.endsWith('.svg')) return value;

  try {
    let data: Buffer;
    if (/^https?:\/\//i.test(value)) {
      const response = await fetch(value, {
        signal: AbortSignal.timeout(15_000),
        headers: { accept: 'image/svg+xml,image/*' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = Buffer.from(await response.arrayBuffer());
    } else {
      data = readFileSync(value);
    }
    const svg = data.toString('utf8');
    if (ANIMATED_SVG.test(svg)) {
      options.logger.warn(
        { background: value },
        'Animiertes SVG wird als statisches Bild verwendet – für Animation WebM/GIF nutzen',
      );
    }
    ensureDir(options.overlaysDir);
    const source = join(options.overlaysDir, 'pause-source.svg');
    writeFileSync(source, data, { mode: 0o600 });
    const image = await loadImage(source);
    const width = Math.max(1, image.width || 1920);
    const height = Math.max(1, image.height || 1080);
    const canvas = createCanvas(width, height);
    canvas.getContext('2d').drawImage(image, 0, 0, width, height);
    const target = join(options.overlaysDir, 'pause-background.png');
    ensureDir(options.overlaysDir);
    writeFileSync(target, canvas.toBuffer('image/png'), { mode: 0o600 });
    return target;
  } catch (error) {
    options.logger.warn(
      { background: value, err: error instanceof Error ? error.message : String(error) },
      'Pausenscreen-Hintergrund konnte nicht geladen werden – nutze Hintergrundfarbe',
    );
    return undefined;
  }
}
