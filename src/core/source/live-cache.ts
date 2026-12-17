import { normalizeHandle } from '../../utils/format.js';
import type { ResolvedStream } from './tiktok.js';

export const DEFAULT_URI_CACHE_MINUTES = 3;
export const MAX_URI_CACHE_MINUTES = 30;
const ROOM_ID_TTL_MS = 15 * 60_000;
const MAX_ROOM_ENTRIES = 500;
const MAX_URI_ENTRIES = 200;
const URL_EXPIRY_SAFETY_MS = 15_000;

interface CachedRoomEntry {
  roomId: string;
  updatedAt: number;
}

interface CachedStreamEntry {
  handle: string;
  stream: ResolvedStream;
  cachedAt: number;
}

/** Parses TikTok's CDN `?expire=<unixSeconds>` query parameter if present. */
export function extractStreamExpiryMs(rawUrl: string): number | null {
  try {
    const parsed = new URL(rawUrl);
    const rawExpire = parsed.searchParams.get('expire');
    if (!rawExpire) return null;
    const numeric = Number(rawExpire);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return numeric > 1e12 ? numeric : numeric * 1000;
  } catch {
    return null;
  }
}

export function clampUriCacheMinutes(minutes: number | undefined): number {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
    return DEFAULT_URI_CACHE_MINUTES;
  }
  return Math.max(0, Math.min(MAX_URI_CACHE_MINUTES, Math.trunc(minutes)));
}

/**
 * Shared in-memory cache for TikTok live `roomId`s, resolved stream URIs, and
 * temporary `www.tiktok.com` WAF cooldown state scoped to one RELAY instance.
 */
export class TikTokRoomCache {
  private readonly rooms = new Map<string, CachedRoomEntry>();
  private readonly streams = new Map<string, CachedStreamEntry>();
  private wafCooldownUntil = 0;
  private mobileUaUntil = 0;

  private streamCacheKey(handle: string, quality: string, sessionKey: string): string {
    return `${handle}|${quality}|${sessionKey}`;
  }

  rememberRoomId(handle: string, roomId: string, now = Date.now()): void {
    const norm = normalizeHandle(handle);
    const cleanRoomId = roomId.trim();
    if (!norm || !/^\d{10,}$/.test(cleanRoomId)) return;
    if (this.rooms.size >= MAX_ROOM_ENTRIES && !this.rooms.has(norm)) {
      const oldest = this.rooms.keys().next().value;
      if (oldest) this.rooms.delete(oldest);
    }
    this.rooms.set(norm, { roomId: cleanRoomId, updatedAt: now });
  }

  getRoomId(handle: string, now = Date.now()): string | null {
    const norm = normalizeHandle(handle);
    if (!norm) return null;
    const entry = this.rooms.get(norm);
    if (!entry) return null;
    if (now - entry.updatedAt > ROOM_ID_TTL_MS) {
      this.rooms.delete(norm);
      return null;
    }
    return entry.roomId;
  }

  clearRoomId(handle: string): void {
    const norm = normalizeHandle(handle);
    if (!norm) return;
    this.rooms.delete(norm);
  }

  rememberStream(
    handle: string,
    quality: string,
    sessionKey: string,
    stream: ResolvedStream,
    now = Date.now(),
  ): void {
    const norm = normalizeHandle(handle);
    if (!norm || !/^https?:\/\//i.test(stream.url)) return;
    const key = this.streamCacheKey(norm, quality, sessionKey);
    if (this.streams.size >= MAX_URI_ENTRIES && !this.streams.has(key)) {
      const oldest = this.streams.keys().next().value;
      if (oldest) this.streams.delete(oldest);
    }
    this.streams.set(key, {
      handle: norm,
      stream: { ...stream },
      cachedAt: now,
    });
  }

  getStream(
    handle: string,
    quality: string,
    sessionKey: string,
    ttlMinutes: number,
    now = Date.now(),
  ): ResolvedStream | null {
    const norm = normalizeHandle(handle);
    const clampedMinutes = clampUriCacheMinutes(ttlMinutes);
    if (!norm || clampedMinutes <= 0) return null;
    const key = this.streamCacheKey(norm, quality, sessionKey);
    const entry = this.streams.get(key);
    if (!entry) return null;
    const ttlMs = clampedMinutes * 60_000;
    if (now - entry.cachedAt >= ttlMs) {
      this.streams.delete(key);
      return null;
    }
    const cdnExpiryMs = extractStreamExpiryMs(entry.stream.url);
    if (cdnExpiryMs !== null && now + URL_EXPIRY_SAFETY_MS >= cdnExpiryMs) {
      this.streams.delete(key);
      return null;
    }
    return { ...entry.stream };
  }

  invalidateStream(handle: string): void {
    const norm = normalizeHandle(handle);
    if (!norm) return;
    for (const [key, entry] of this.streams.entries()) {
      if (entry.handle === norm) {
        this.streams.delete(key);
      }
    }
  }

  invalidateHandle(handle: string): void {
    this.clearRoomId(handle);
    this.invalidateStream(handle);
  }

  markWafBlocked(durationMs = 180_000, now = Date.now()): void {
    this.wafCooldownUntil = Math.max(this.wafCooldownUntil, now + Math.max(0, durationMs));
  }

  isWafBlocked(now = Date.now()): boolean {
    return now < this.wafCooldownUntil;
  }

  getWafCooldownRemainingMs(now = Date.now()): number {
    return Math.max(0, this.wafCooldownUntil - now);
  }

  preferMobileUa(durationMs = 15 * 60_000, now = Date.now()): void {
    this.mobileUaUntil = Math.max(this.mobileUaUntil, now + Math.max(0, durationMs));
  }

  prefersMobileUa(now = Date.now()): boolean {
    return now < this.mobileUaUntil;
  }

  clear(): void {
    this.rooms.clear();
    this.streams.clear();
    this.wafCooldownUntil = 0;
    this.mobileUaUntil = 0;
  }
}
