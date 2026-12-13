import type { Logger } from 'pino';
import type { ChatMessage } from '../overlays/chat-service.js';
import type { ReplayChatEntry } from './parser.js';

export interface ChatReplayServiceOptions {
  entries: ReplayChatEntry[];
  getVideoPositionMs: () => number | null;
  getDelayMs: () => number;
  getShiftMs: () => number;
  onMessages: (messages: ChatMessage[]) => void;
  logger: Logger;
  tickIntervalMs?: number;
  maxVisibleMessages?: number;
}

/**
 * Returns the index of the first entry with `t_ms > targetMs` (upper bound).
 * Entries must be sorted ascending by `t_ms`.
 */
export function upperBoundByTime(entries: readonly ReplayChatEntry[], targetMs: number): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid]!.t_ms <= targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Replays a pre-imported, chronologically sorted chatlog in lockstep with a
 * playing media file, reacting cleanly to forward/backward seeks, DelayBuffer
 * offsets, and live time-offset adjustments without hitting external APIs.
 */
export class ChatReplayService {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private lastFingerprint = '';
  private readonly maxVisible: number;
  private readonly tickIntervalMs: number;

  constructor(private readonly options: ChatReplayServiceOptions) {
    this.maxVisible = options.maxVisibleMessages ?? 80;
    this.tickIntervalMs = Math.max(100, options.tickIntervalMs ?? 500);
  }

  start(): void {
    this.stop(false);
    this.stopped = false;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.tickIntervalMs);
    this.timer.unref?.();
  }

  stop(clear = true): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (clear) {
      this.lastFingerprint = '';
      this.options.onMessages([]);
    }
  }

  /** Re-evaluates visible messages immediately (e.g. after live offset adjustment). */
  refresh(): void {
    if (this.stopped) return;
    this.tick();
  }

  tick(): void {
    if (this.stopped) return;
    const videoPosMs = this.options.getVideoPositionMs();
    if (videoPosMs === null || !Number.isFinite(videoPosMs)) return;

    const delayMs = Math.max(0, this.options.getDelayMs());
    const shiftMs = this.options.getShiftMs();
    const targetMs = videoPosMs - delayMs - shiftMs;
    const entries = this.options.entries;
    const endIdx = upperBoundByTime(entries, targetMs);
    const startIdx = Math.max(0, endIdx - this.maxVisible);
    const slice = entries.slice(startIdx, endIdx);

    const fingerprint = slice.map((item) => `${item.id}:${item.text}`).join('\n');
    if (fingerprint === this.lastFingerprint) return;
    this.lastFingerprint = fingerprint;

    const nowMs = Date.now();
    const messages: ChatMessage[] = slice.map((entry) => ({
      id: entry.id,
      username: entry.username,
      ...(entry.displayName ? { displayName: entry.displayName } : {}),
      text: entry.text,
      ...(entry.badges ? { badges: entry.badges } : {}),
      ...(entry.tier ? { tier: entry.tier } : {}),
      receivedAt: new Date(nowMs),
      timestamp: new Date(nowMs),
    }));
    this.options.onMessages(messages);
  }
}
