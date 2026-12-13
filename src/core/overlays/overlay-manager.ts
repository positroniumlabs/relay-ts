import { join } from 'node:path';
import type { Logger } from 'pino';
import type { MediaConfig } from '../config/loader.js';
import type { Settings } from '../config/schema.js';
import { ensureDir, writeFileAtomic } from '../../utils/fs.js';
import { isBroadcastCanvasMode } from './canvas-utils.js';
import {
  clockFilter,
  earningsFilter,
  resolveFont,
  textFilter,
} from './drawtext.js';

export interface OverlayManagerOptions {
  media: MediaConfig;
  overlaysDir: string;
  logger: Logger;
}

export interface PreparedOverlays {
  filters: string[];
  fontFile: string | null;
}

/**
 * Prepares fallback drawtext filters (clock/text/earnings) and resolves the
 * overlay font used by the pause screen and local-media countdown.
 */
export class OverlayManager {
  private readonly options: OverlayManagerOptions;
  private fontFile: string | null;
  private directory: string | null = null;
  private textFile: string | null = null;
  private earningsFile: string | null = null;
  private lastEarningsText = '';
  private warnedFont = false;
  private settings: Settings;

  constructor(options: OverlayManagerOptions, settings: Settings) {
    this.options = options;
    this.settings = settings;
    this.fontFile = resolveFont(options.media.overlayFont);
    if (!this.fontFile && !this.warnedFont) {
      this.warnedFont = true;
      this.options.logger.warn(
        { candidates: options.media.overlayFont || 'auto' },
        'Keine Overlay-Schrift gefunden – Uhr/Text-Overlays werden deaktiviert',
      );
    }
  }

  updateSettings(settings: Settings): void {
    this.settings = settings;
  }

  prepare(): PreparedOverlays {
    if (!this.fontFile) return { filters: [], fontFile: null };
    const filters: string[] = [];
    if (!isBroadcastCanvasMode(this.settings)) {
      this.directory = join(this.options.overlaysDir, 'active');
      ensureDir(this.directory);
      this.textFile = join(this.directory, 'text.txt');
      this.earningsFile = join(this.directory, 'earnings.txt');
      writeFileAtomic(this.textFile, this.settings.overlays.text.text || '', 0o600);
      writeFileAtomic(this.earningsFile, this.lastEarningsText, 0o600);

      const clock = clockFilter(this.settings, this.fontFile);
      if (clock) filters.push(clock);
      const text = textFilter(this.settings, this.fontFile, this.textFile);
      if (text) filters.push(text);
      const earnings = earningsFilter(this.settings, this.fontFile, this.earningsFile);
      if (earnings) filters.push(earnings);
    }
    return { filters, fontFile: this.fontFile };
  }

  updateEarnings(text: string): void {
    this.lastEarningsText = text;
    if (!isBroadcastCanvasMode(this.settings) && this.earningsFile) {
      writeFileAtomic(this.earningsFile, text, 0o600);
    }
  }

  updateText(text: string): void {
    if (isBroadcastCanvasMode(this.settings) || !this.textFile) return;
    writeFileAtomic(this.textFile, text, 0o600);
  }

  get font(): string | null {
    return this.fontFile;
  }
}
