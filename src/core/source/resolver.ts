import { existsSync, readFileSync, statSync } from 'node:fs';
import type { Logger } from 'pino';
import type { Settings, SourceCookieMode, StreamerConfig } from '../config/schema.js';
import type { MediaConfig } from '../config/loader.js';
import { ResolveError, StreamerOfflineError } from '../../utils/errors.js';
import { runCommand } from '../../utils/process.js';
import { normalizeHandle } from '../../utils/format.js';
import {
  clampUriCacheMinutes,
  DEFAULT_URI_CACHE_MINUTES,
  TikTokRoomCache,
} from './live-cache.js';
import {
  looksOffline,
  normalizeTikTokUrl,
  selectFormat,
  type ResolvedStream,
  type TikTokInfo,
} from './tiktok.js';

export interface ResolveOptions {
  bypassUriCache?: boolean;
}

export interface ResolverDeps {
  media: MediaConfig;
  logger: Logger;
  cookiesFile: string;
  settings?: Settings;
  roomCache?: TikTokRoomCache;
  /**
   * Per-streamer TikTok session (#95). Falls back to `cookiesFile` when the
   * streamer has no explicit account.
   */
  sessionFor?: (streamer: StreamerConfig) => { cookieFile: string | null; cookieHeader: string | null };
  redact?: (text: string) => string;
  runner?: typeof runCommand;
  /** Injectable for tests; defaults to the TikTok mobile API. */
  apiLive?: (streamer: StreamerConfig) => Promise<ResolvedStream>;
}

export function buildResolveArgs(
  streamer: StreamerConfig,
  options: { cookiesFile: string; media: MediaConfig },
): string[] {
  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--no-playlist',
    '--no-progress',
    '--no-check-formats',
    '--socket-timeout',
    '20',
    '--retries',
    '3',
  ];
  if (options.cookiesFile && existsSync(options.cookiesFile) && statSync(options.cookiesFile).size > 0) {
    args.push('--cookies', options.cookiesFile);
  }
  args.push(normalizeTikTokUrl(streamer.tiktok));
  return args;
}

function parseCookieMap(path: string): Map<string, string> | null {
  if (!path || !existsSync(path) || statSync(path).size === 0) return null;
  const now = Math.floor(Date.now() / 1000);
  const values = new Map<string, string>();
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    let line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
    else if (line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    const expiry = Number(parts[4]);
    if (Number.isFinite(expiry) && expiry > 0 && expiry < now) continue;
    values.set(parts[5]!, parts[6]!);
  }
  return values.size > 0 ? values : null;
}

/** Read a Netscape cookie file into an HTTP Cookie header (incl. HttpOnly). */
export function readCookieHeader(path: string): string | null {
  const values = parseCookieMap(path);
  if (!values) return null;
  return [...values.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

/** Extract TikTok `sessionid` + `tt-target-idc` from a Netscape cookie file for Webcast auth. */
export function readCookieSession(
  path: string,
): { sessionId: string; ttTargetIdc: string | null } | null {
  const values = parseCookieMap(path);
  if (!values) return null;
  const sessionId = (values.get('sessionid') ?? values.get('sessionid_ss') ?? values.get('sid_tt') ?? '').trim();
  if (!sessionId) return null;
  const ttTargetIdc = (values.get('tt-target-idc') ?? '').trim() || null;
  return { sessionId, ttTargetIdc };
}

interface ApiLiveQuality {
  url: string;
  vcodec: string;
  height: number | null;
  bitrate: number;
  formatId: string;
  isH264: boolean;
}

function parseStreamData(
  raw: unknown,
  label: string,
): ApiLiveQuality[] {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const data = (parsed as Record<string, unknown>).data;
  if (!data || typeof data !== 'object') return [];

  const result: ApiLiveQuality[] = [];
  for (const [quality, value] of Object.entries(data as Record<string, unknown>)) {
    if (quality === 'ao' || !value || typeof value !== 'object') continue;
    const main = (value as Record<string, unknown>).main;
    if (!main || typeof main !== 'object') continue;
    const mainRecord = main as Record<string, unknown>;
    const url = mainRecord.flv ?? mainRecord.hls;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;

    let vcodec = '';
    let height: number | null = null;
    let bitrate = 0;
    const sdk = mainRecord.sdk_params;
    if (typeof sdk === 'string') {
      try {
        const params = JSON.parse(sdk) as Record<string, unknown>;
        vcodec = String(params.VCodec ?? params.vcodec ?? '');
        bitrate = Number(params.vbitrate ?? 0) || 0;
        const resolution = String(params.resolution ?? '');
        const match = /(\d+)x(\d+)/.exec(resolution);
        if (match) height = Math.max(Number(match[1]), Number(match[2]));
      } catch {
        // Ignore malformed sdk_params.
      }
    }
    result.push({
      url,
      vcodec,
      height,
      bitrate,
      formatId: `${label}-${quality}`,
      isH264: !vcodec || /^(avc|h264)/i.test(vcodec),
    });
  }
  return result;
}

const DEFAULT_TIKTOK_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_TIKTOK_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function readResponseJson(response: Response): Promise<unknown> {
  const withText = response as Response & {
    text?: () => Promise<string>;
    json?: () => Promise<unknown>;
  };
  if (typeof withText.text === 'function') {
    const raw = await withText.text();
    if (!raw.trim()) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  return (await withText.json()) as unknown;
}

function parseFlvPullMap(raw: unknown): ApiLiveQuality[] {
  if (!raw || typeof raw !== 'object') return [];
  const heightByKey: Record<string, number> = {
    ORIGION: 1080,
    FULL_HD1: 1080,
    HD1: 720,
    SD2: 540,
    SD1: 480,
  };
  const result: ApiLiveQuality[] = [];
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val !== 'string' || !/^https?:\/\//i.test(val)) continue;
    result.push({
      url: val,
      vcodec: 'h264',
      height: heightByKey[key] ?? null,
      bitrate: 0,
      formatId: `webcast-${key.toLowerCase()}`,
      isH264: true,
    });
  }
  return result;
}

export interface ProfileRoomStatus {
  state: 'live' | 'offline' | 'unknown';
  roomId?: string;
  nickname?: string;
}

/** Extract the active `roomId` from a TikTok profile HTML page (`__UNIVERSAL_DATA_FOR_REHYDRATION__` / `SIGI_STATE`). */
export function extractProfileRoomStatus(html: string): ProfileRoomStatus {
  const uniMatch = /<script\s+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i.exec(
    html,
  );
  if (uniMatch?.[1]) {
    try {
      const parsed = JSON.parse(uniMatch[1]) as {
        __DEFAULT_SCOPE__?: {
          'webapp.user-detail'?: {
            statusCode?: number;
            userInfo?: {
              user?: { roomId?: unknown; nickname?: unknown };
            };
          };
        };
      };
      const detail = parsed.__DEFAULT_SCOPE__?.['webapp.user-detail'];
      const user = detail?.userInfo?.user;
      const roomId = user?.roomId;
      const nickname =
        typeof user?.nickname === 'string'
          ? user.nickname
          : undefined;
      if (typeof roomId === 'string' && /^\d{10,}$/.test(roomId)) {
        return { state: 'live', roomId, nickname };
      }
      if (
        detail?.statusCode === 0 &&
        user &&
        typeof user === 'object' &&
        (roomId === '' || roomId === '0' || roomId === null || roomId === undefined)
      ) {
        return { state: 'offline', nickname };
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const sigiMatch = /<script\s+id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (sigiMatch?.[1]) {
    try {
      const parsed = JSON.parse(sigiMatch[1]) as {
        LiveRoom?: {
          liveRoomUserInfo?: {
            user?: { roomId?: unknown; nickname?: unknown; status?: unknown };
            liveRoom?: { status?: unknown };
          };
        };
      };
      const liveRoomUserInfo = parsed.LiveRoom?.liveRoomUserInfo;
      const user = liveRoomUserInfo?.user;
      const roomId = user?.roomId;
      const nickname = typeof user?.nickname === 'string' ? user.nickname : undefined;
      const rawStatus = user?.status ?? liveRoomUserInfo?.liveRoom?.status;
      const hasStatus = rawStatus !== undefined && rawStatus !== null && rawStatus !== '';
      const statusNum = hasStatus ? Number(rawStatus) : NaN;
      if (Number.isFinite(statusNum)) {
        if (statusNum === 2 && typeof roomId === 'string' && /^\d{10,}$/.test(roomId)) {
          return { state: 'live', roomId, nickname };
        }
        if (statusNum !== 2) {
          return { state: 'offline', nickname };
        }
      }
      if (typeof roomId === 'string' && /^\d{10,}$/.test(roomId)) {
        return { state: 'live', roomId, nickname };
      }
      if (roomId === '') {
        return { state: 'offline', nickname };
      }
    } catch {
      // ignore malformed JSON
    }
  }

  return { state: 'unknown' };
}

function hasSsrRoomState(html: string): boolean {
  const uniMatch = /<script\s+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i.exec(
    html,
  );
  if (uniMatch?.[1]?.includes('"webapp.user-detail"')) return true;
  const sigiMatch = /<script\s+id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (sigiMatch?.[1]?.includes('"LiveRoom"') && sigiMatch[1].includes('"liveRoomUserInfo"')) {
    return true;
  }
  return false;
}

function isSlardarWafHtml(html: string): boolean {
  return /slardarClient|SlardarWAF|_wafchallengeid/i.test(html);
}

async function fetchHtmlProfileStatus(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{
  status: number;
  rateLimited: boolean;
  hasSsrState: boolean;
  slardarWaf: boolean;
  profile: ProfileRoomStatus;
}> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 429) {
    return {
      status: 429,
      rateLimited: true,
      hasSsrState: false,
      slardarWaf: false,
      profile: { state: 'unknown' },
    };
  }
  if (!response.ok || typeof response.text !== 'function') {
    return {
      status: response.status,
      rateLimited: false,
      hasSsrState: false,
      slardarWaf: false,
      profile: { state: 'unknown' },
    };
  }
  const html = await response.text();
  const hasSsrState = hasSsrRoomState(html);
  return {
    status: response.status,
    rateLimited: false,
    hasSsrState,
    slardarWaf: !hasSsrState && isSlardarWafHtml(html),
    profile: extractProfileRoomStatus(html),
  };
}

export interface FetchTikTokRoomOptions {
  handle: string;
  cookie?: string | null;
  userAgent?: string;
  timeoutMs?: number;
  statusOnly?: boolean;
  skipApiLive?: boolean;
  skipInvalidate?: boolean;
  roomCache?: TikTokRoomCache;
  cachedRoomId?: string | null;
}

export interface FetchTikTokRoomResult {
  ok: boolean;
  status: number;
  rateLimited?: boolean;
  wafBlocked?: boolean;
  apiLiveEmpty?: boolean;
  roomId?: string;
  payload: unknown;
}

function buildOfflineRoomPayload(handle: string): unknown {
  return {
    data: {
      user: { uniqueId: handle, status: 4 },
      liveRoom: { status: 4 },
    },
  };
}

export function extractRoomIdAndLiveFromPayload(payload: unknown): {
  live: boolean | null;
  roomId: string | null;
} {
  if (!payload || typeof payload !== 'object') return { live: null, roomId: null };
  const data = (payload as Record<string, unknown>).data;
  if (!data || typeof data !== 'object') return { live: null, roomId: null };
  const dataRecord = data as Record<string, unknown>;
  const user =
    dataRecord.user && typeof dataRecord.user === 'object'
      ? (dataRecord.user as Record<string, unknown>)
      : {};
  const liveRoom =
    dataRecord.liveRoom && typeof dataRecord.liveRoom === 'object'
      ? (dataRecord.liveRoom as Record<string, unknown>)
      : {};
  const rawStatus = user.status ?? liveRoom.status;
  const status = rawStatus === undefined || rawStatus === null ? NaN : Number(rawStatus);
  const rawRoomId = user.roomId ?? liveRoom.roomId;
  const roomId =
    typeof rawRoomId === 'string' && /^\d{10,}$/.test(rawRoomId)
      ? rawRoomId
      : typeof rawRoomId === 'number' && Number.isFinite(rawRoomId)
        ? String(rawRoomId)
        : null;
  if (status === 2) return { live: true, roomId };
  if (status === 4) return { live: false, roomId: null };
  return { live: null, roomId };
}

/**
 * Queries `webcast.tiktok.com/webcast/room/info` directly by `roomId` (runs on
 * TikTok's nginx webcast origin instead of Akamai-protected `www.tiktok.com`).
 */
export async function fetchWebcastRoomInfoPayload(options: {
  handle: string;
  roomId: string;
  cookie?: string | null;
  userAgent?: string;
  timeoutMs?: number;
  nickname?: string;
  apiLiveEmpty?: boolean;
}): Promise<FetchTikTokRoomResult & { liveStatus?: number }> {
  const handle = normalizeHandle(options.handle);
  const ua = options.userAgent || DEFAULT_TIKTOK_UA;
  const timeoutMs = options.timeoutMs ?? 6_000;
  const webcastUrl = `https://webcast.tiktok.com/webcast/room/info/?aid=1988&room_id=${encodeURIComponent(options.roomId)}`;
  try {
    const roomRes = await fetch(webcastUrl, {
      headers: {
        accept: 'application/json',
        'user-agent': ua,
        ...(options.cookie ? { cookie: options.cookie } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (roomRes.status === 429) {
      return {
        ok: false,
        status: 429,
        rateLimited: true,
        apiLiveEmpty: options.apiLiveEmpty,
        payload: null,
      };
    }
    if (!roomRes.ok) {
      return { ok: false, status: roomRes.status, apiLiveEmpty: options.apiLiveEmpty, payload: null };
    }
    const roomJson = (await readResponseJson(roomRes)) as { data?: Record<string, unknown> } | null;
    const d = roomJson?.data;
    if (!d || typeof d !== 'object') {
      return { ok: false, status: roomRes.status, apiLiveEmpty: options.apiLiveEmpty, payload: null };
    }
    // Webcast returns `{ message: 'Request params error' }` with no id/status when roomId is invalid.
    if (d.status === undefined && d.id === undefined && d.id_str === undefined) {
      return { ok: false, status: roomRes.status, apiLiveEmpty: options.apiLiveEmpty, payload: null };
    }
    const owner = d.owner && typeof d.owner === 'object' ? (d.owner as Record<string, unknown>) : {};
    const streamUrl =
      d.stream_url && typeof d.stream_url === 'object'
        ? (d.stream_url as Record<string, unknown>)
        : {};
    const age =
      d.age_restricted && typeof d.age_restricted === 'object'
        ? Boolean((d.age_restricted as Record<string, unknown>).restricted)
        : false;
    const avatarThumb =
      owner.avatar_thumb && typeof owner.avatar_thumb === 'object'
        ? ((owner.avatar_thumb as { url_list?: unknown[] }).url_list?.[0] ?? null)
        : null;
    const roomIdStr = String(d.id_str ?? d.id ?? options.roomId);
    const liveStatus = Number(d.status ?? 2);
    const userCount =
      typeof d.user_count === 'number'
        ? d.user_count
        : Number((d.stats as Record<string, unknown> | undefined)?.user_count ?? NaN);

    return {
      ok: true,
      status: 200,
      apiLiveEmpty: options.apiLiveEmpty,
      roomId: roomIdStr,
      liveStatus,
      payload: {
        data: {
          user: {
            uniqueId: typeof owner.display_id === 'string' ? owner.display_id : handle,
            nickname: typeof owner.nickname === 'string' ? owner.nickname : options.nickname,
            avatarThumb: typeof avatarThumb === 'string' ? avatarThumb : undefined,
            roomId: roomIdStr,
            status: liveStatus,
          },
          liveRoom: {
            roomId: roomIdStr,
            status: liveStatus,
            title: typeof d.title === 'string' ? d.title : '',
            userCount: Number.isFinite(userCount) ? userCount : undefined,
            liveRoomStats: Number.isFinite(userCount) ? { userCount } : undefined,
            ageRestricted: age,
            streamData: streamUrl.live_core_sdk_data ?? undefined,
            flvPullUrl: streamUrl.flv_pull_url ?? undefined,
            hlsPullUrl: typeof streamUrl.hls_pull_url === 'string' ? streamUrl.hls_pull_url : undefined,
          },
        },
      },
    };
  } catch {
    return { ok: false, status: 0, apiLiveEmpty: options.apiLiveEmpty, payload: null };
  }
}

/**
 * Fetches TikTok live room info via cached `roomId` (`webcast.tiktok.com`),
 * `/api-live/user/room`, or fallback to `@handle` / `@handle/live` SSR +
 * `webcast.tiktok.com/webcast/room/info`.
 */
export async function fetchTikTokRoomPayload(
  options: FetchTikTokRoomOptions,
): Promise<FetchTikTokRoomResult> {
  const handle = normalizeHandle(options.handle);
  if (!handle) return { ok: false, status: 400, payload: null };

  const baseUa = options.userAgent || DEFAULT_TIKTOK_UA;
  let effectiveUa = options.roomCache?.prefersMobileUa() ? MOBILE_TIKTOK_UA : baseUa;
  const timeoutMs = options.timeoutMs ?? 6_000;
  let apiLiveEmpty = false;
  let lastStatus = 0;

  const knownRoomId = options.cachedRoomId?.trim() || options.roomCache?.getRoomId(handle);
  if (knownRoomId) {
    const direct = await fetchWebcastRoomInfoPayload({
      handle,
      roomId: knownRoomId,
      cookie: options.cookie,
      userAgent: effectiveUa,
      timeoutMs,
    });
    if (direct.ok && direct.payload) {
      if (direct.liveStatus === 2) {
        options.roomCache?.rememberRoomId(handle, direct.roomId ?? knownRoomId);
        return direct;
      }
      // Cached room ended: clear stale cache entries. Status-only polls can stop
      // right here without scraping www.tiktok.com; active stream resolution
      // falls through once in case the streamer immediately started a new room.
      if (!options.skipInvalidate) {
        options.roomCache?.invalidateHandle(handle);
      }
      if (options.statusOnly && direct.liveStatus !== undefined) {
        return {
          ok: true,
          status: 200,
          payload: buildOfflineRoomPayload(handle),
        };
      }
    } else if (direct.status === 404 || direct.status === 200) {
      // HTTP 200 without id/status (e.g. "user is in blocklist" or "Request params error")
      // means the cached roomId is invalid or restricted and must not stay pinned.
      options.roomCache?.clearRoomId(handle);
    }
  }

  if (!options.skipApiLive) {
    try {
      const url = new URL('https://www.tiktok.com/api-live/user/room');
      url.searchParams.set('aid', '1988');
      url.searchParams.set('sourceType', '54');
      url.searchParams.set('uniqueId', handle);
      const response = await fetch(url.toString(), {
        headers: {
          accept: 'application/json',
          referer: `https://www.tiktok.com/@${handle}/live`,
          'user-agent': effectiveUa,
          ...(options.cookie ? { cookie: options.cookie } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = response.status;
      if (response.status === 429) {
        options.roomCache?.markWafBlocked();
        return { ok: false, status: 429, rateLimited: true, payload: null };
      }
      if (response.ok) {
        const json = await readResponseJson(response);
        if (json && typeof json === 'object' && 'data' in json) {
          const parsed = extractRoomIdAndLiveFromPayload(json);
          if (parsed.live === true && parsed.roomId) {
            options.roomCache?.rememberRoomId(handle, parsed.roomId);
          } else if (parsed.live === false && !options.skipInvalidate) {
            options.roomCache?.invalidateHandle(handle);
          }
          if (!options.statusOnly || parsed.live !== null) {
            return {
              ok: true,
              status: response.status,
              roomId: parsed.roomId ?? undefined,
              payload: json,
            };
          }
        }
        apiLiveEmpty = true;
      } else if (response.status === 401 || response.status === 403) {
        apiLiveEmpty = true;
      }
    } catch {
      // Fall through to profile/live SSR + webcast/room/info fallback.
    }
  }

  // Fallback: resolve roomId from TikTok SSR HTML (`/@handle`, then `/@handle/live`),
  // then query webcast/room/info. `/@handle` carries `webapp.user-detail` directly, while
  // `/@handle/live` may only render an empty `CurrentRoom` shell (without `LiveRoom`).
  try {
    let htmlHeaders: Record<string, string> = {
      accept: 'text/html,application/xhtml+xml',
      'user-agent': effectiveUa,
      ...(options.cookie ? { cookie: options.cookie } : {}),
    };
    const encoded = encodeURIComponent(handle);
    let htmlResult = await fetchHtmlProfileStatus(
      `https://www.tiktok.com/@${encoded}`,
      htmlHeaders,
      timeoutMs,
    );
    if (htmlResult.rateLimited) {
      options.roomCache?.markWafBlocked();
      return { ok: false, status: 429, rateLimited: true, apiLiveEmpty, payload: null };
    }
    if (htmlResult.status === 401 || htmlResult.status === 403) {
      if (htmlResult.status === 403) options.roomCache?.markWafBlocked();
      return { ok: false, status: htmlResult.status, apiLiveEmpty, payload: null };
    }
    // Desktop Chrome UA often hits TikTok's SlardarWAF JS challenge while Mobile Safari UA
    // returns full SSR HTML directly. Stick to Mobile UA across subsequent requests.
    if (htmlResult.slardarWaf && effectiveUa !== MOBILE_TIKTOK_UA) {
      options.roomCache?.preferMobileUa();
      effectiveUa = MOBILE_TIKTOK_UA;
      htmlHeaders = {
        accept: 'text/html,application/xhtml+xml',
        'user-agent': MOBILE_TIKTOK_UA,
        ...(options.cookie ? { cookie: options.cookie } : {}),
      };
      const mobileResult = await fetchHtmlProfileStatus(
        `https://www.tiktok.com/@${encoded}`,
        htmlHeaders,
        timeoutMs,
      );
      if (mobileResult.rateLimited) {
        options.roomCache?.markWafBlocked();
        return { ok: false, status: 429, rateLimited: true, apiLiveEmpty, payload: null };
      }
      if (mobileResult.status === 401 || mobileResult.status === 403) {
        if (mobileResult.status === 403) options.roomCache?.markWafBlocked();
        return { ok: false, status: mobileResult.status, apiLiveEmpty, payload: null };
      }
      if (mobileResult.profile.state !== 'unknown' || mobileResult.hasSsrState) {
        htmlResult = mobileResult;
      }
    }
    if (htmlResult.profile.state === 'unknown') {
      const liveFallback = await fetchHtmlProfileStatus(
        `https://www.tiktok.com/@${encoded}/live`,
        htmlHeaders,
        timeoutMs,
      );
      if (liveFallback.rateLimited) {
        options.roomCache?.markWafBlocked();
        return { ok: false, status: 429, rateLimited: true, apiLiveEmpty, payload: null };
      }
      if (liveFallback.status === 403) {
        options.roomCache?.markWafBlocked();
      }
      if (liveFallback.profile.state !== 'unknown') {
        htmlResult = liveFallback;
      } else if (!htmlResult.hasSsrState && liveFallback.hasSsrState) {
        htmlResult = liveFallback;
      } else if (liveFallback.status && !htmlResult.status) {
        htmlResult = liveFallback;
      }
    }

    const { profile, hasSsrState } = htmlResult;
    if (profile.state === 'offline') {
      if (!options.skipInvalidate) {
        options.roomCache?.invalidateHandle(handle);
      }
      return {
        ok: true,
        status: 200,
        apiLiveEmpty,
        payload: buildOfflineRoomPayload(handle),
      };
    }
    if (profile.state !== 'live' || !profile.roomId) {
      const failureStatus = hasSsrState
        ? 200
        : htmlResult.status && htmlResult.status !== 200
          ? htmlResult.status
          : lastStatus || htmlResult.status || 200;
      const wafBlocked = !hasSsrState && htmlResult.slardarWaf;
      if (wafBlocked) {
        options.roomCache?.markWafBlocked();
      }
      return { ok: false, status: failureStatus, wafBlocked, apiLiveEmpty, payload: null };
    }

    options.roomCache?.rememberRoomId(handle, profile.roomId);
    if (options.statusOnly) {
      return {
        ok: true,
        status: 200,
        apiLiveEmpty,
        roomId: profile.roomId,
        payload: {
          data: {
            user: { uniqueId: handle, status: 2, roomId: profile.roomId, nickname: profile.nickname },
            liveRoom: { status: 2, roomId: profile.roomId },
          },
        },
      };
    }

    return await fetchWebcastRoomInfoPayload({
      handle,
      roomId: profile.roomId,
      cookie: options.cookie,
      userAgent: effectiveUa,
      timeoutMs,
      nickname: profile.nickname,
      apiLiveEmpty,
    });
  } catch {
    return { ok: false, status: lastStatus || 0, apiLiveEmpty, payload: null };
  }
}

export interface ApiLiveResult {
  url: string;
  vcodec: string;
  height: number | null;
  formatId: string;
  isH264: boolean;
  title: string;
}

/** Parse TikTok's /api-live/user/room response, including liveSubOnly rooms. */
export function parseApiLivePayload(
  payload: unknown,
  quality: StreamerConfig['quality'],
): ApiLiveResult {
  if (!payload || typeof payload !== 'object') {
    throw new ResolveError('TikTok Live-API lieferte keine Daten');
  }
  const data = (payload as Record<string, unknown>).data;
  if (!data || typeof data !== 'object') {
    throw new StreamerOfflineError('TikTok meldet keinen aktiven Live-Room');
  }
  const dataRecord = data as Record<string, unknown>;
  const user = dataRecord.user && typeof dataRecord.user === 'object'
    ? (dataRecord.user as Record<string, unknown>)
    : {};
  const liveRoom = dataRecord.liveRoom && typeof dataRecord.liveRoom === 'object'
    ? (dataRecord.liveRoom as Record<string, unknown>)
    : {};
  const liveStatus = Number(user.status ?? liveRoom.status ?? 0);
  if (liveStatus !== 2) {
    throw new StreamerOfflineError('TikTok meldet keinen aktiven Live-Room');
  }

  const streamData = liveRoom.streamData && typeof liveRoom.streamData === 'object'
    ? (liveRoom.streamData as Record<string, unknown>)
    : {};
  const pull = streamData.pull_data && typeof streamData.pull_data === 'object'
    ? (streamData.pull_data as Record<string, unknown>)
    : {};
  const hevc = liveRoom.hevcStreamData && typeof liveRoom.hevcStreamData === 'object'
    ? (liveRoom.hevcStreamData as Record<string, unknown>)
    : {};
  const hevcPull = hevc.pull_data && typeof hevc.pull_data === 'object'
    ? (hevc.pull_data as Record<string, unknown>)
    : {};
  const formats = [
    ...parseStreamData(pull.stream_data, 'api-live'),
    ...parseStreamData(hevcPull.stream_data, 'api-live-hevc'),
  ];
  if (formats.length === 0) {
    formats.push(...parseFlvPullMap(liveRoom.flvPullUrl));
    if (
      formats.length === 0 &&
      typeof liveRoom.hlsPullUrl === 'string' &&
      /^https?:\/\//i.test(liveRoom.hlsPullUrl)
    ) {
      formats.push({
        url: liveRoom.hlsPullUrl,
        vcodec: 'h264',
        height: null,
        bitrate: 0,
        formatId: 'webcast-hls',
        isH264: true,
      });
    }
  }
  if (formats.length === 0) {
    throw new ResolveError(
      'TikTok meldet den Stream als live, liefert aber ohne gültige Login-Session keine Stream-URL',
    );
  }

  const targetHeight =
    quality === 'best' ? null : Number(quality.replace('p', '')) || null;
  const h264 = formats.filter((format) => format.isH264);
  let candidates = h264.length > 0 ? h264 : formats;
  if (targetHeight) {
    const withinQuality = candidates.filter(
      (format) => format.height === null || format.height <= targetHeight,
    );
    if (withinQuality.length > 0) candidates = withinQuality;
  }
  candidates.sort(
    (left, right) =>
      (right.height ?? 0) - (left.height ?? 0) || right.bitrate - left.bitrate,
  );
  const selected = candidates[0]!;
  return {
    url: selected.url,
    vcodec: selected.vcodec,
    height: selected.height,
    formatId: selected.formatId,
    isH264: selected.isH264,
    title: String(liveRoom.title ?? '') || '',
  };
}

function isCookieFallbackError(error: unknown): boolean {
  if (error instanceof StreamerOfflineError) return false;
  const msg = error instanceof Error ? error.message : String(error);
  return /ohne gültige Login-Session|age[- ]?restricted|HTTP (?:401|403)|403:\s*Forbidden|sign in|log(?: |-)?in required|login/i.test(
    msg,
  );
}

function shouldRetryApiLiveWithCookie(error: unknown): boolean {
  if (isCookieFallbackError(error)) return true;
  if (error instanceof StreamerOfflineError) return true;
  if (error instanceof ResolveError) {
    return /keine Daten/i.test(error.message);
  }
  return false;
}

function payloadIsAgeRestricted(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const data = (payload as Record<string, unknown>).data;
  if (!data || typeof data !== 'object') return false;
  const dataRecord = data as Record<string, unknown>;
  const liveRoom =
    dataRecord.liveRoom && typeof dataRecord.liveRoom === 'object'
      ? (dataRecord.liveRoom as Record<string, unknown>)
      : {};
  return Boolean(
    liveRoom.ageRestricted ??
      liveRoom.age_restricted ??
      dataRecord.ageRestricted ??
      dataRecord.age_restricted,
  );
}

export class TikTokResolver {
  private readonly deps: ResolverDeps;
  private readonly roomCache: TikTokRoomCache;
  private uriCacheMinutes: number;
  private cookieMode: SourceCookieMode;
  private ytDlp403Until = 0;

  constructor(deps: ResolverDeps) {
    this.deps = deps;
    this.roomCache = deps.roomCache ?? new TikTokRoomCache();
    this.uriCacheMinutes = clampUriCacheMinutes(
      deps.settings?.source.uri_cache_minutes ?? DEFAULT_URI_CACHE_MINUTES,
    );
    this.cookieMode = deps.settings?.source.cookie_mode ?? 'fallback';
  }

  updateSettings(settings: Settings): void {
    this.uriCacheMinutes = clampUriCacheMinutes(settings.source.uri_cache_minutes);
    this.cookieMode = settings.source.cookie_mode ?? 'fallback';
  }

  private cacheSessionKey(session?: { cookieFile: string | null; cookieHeader: string | null }): string {
    if (this.cookieMode === 'never') return 'never';
    const raw = session?.cookieFile ?? this.deps.cookiesFile ?? '';
    return this.cookieMode === 'fallback' ? `fallback:${raw}` : `always:${raw}`;
  }

  private getSessionCookie(session?: { cookieFile: string | null; cookieHeader: string | null }): {
    cookieFile: string;
    cookieHeader: string | null;
  } {
    const cookieFile = session?.cookieFile ?? this.deps.cookiesFile ?? '';
    const cookieHeader = session?.cookieHeader ?? (cookieFile ? readCookieHeader(cookieFile) : null);
    return { cookieFile, cookieHeader };
  }

  invalidate(streamerOrHandle: StreamerConfig | string, mode: 'stream' | 'all' = 'stream'): void {
    const raw = typeof streamerOrHandle === 'string' ? streamerOrHandle : streamerOrHandle.tiktok;
    const handle = normalizeHandle(raw);
    if (!handle) return;
    if (mode === 'all') {
      this.roomCache.invalidateHandle(handle);
    } else {
      this.roomCache.invalidateStream(handle);
    }
  }

  async resolve(streamer: StreamerConfig, options?: ResolveOptions): Promise<ResolvedStream> {
    if (streamer.tiktok.startsWith('rtmp://') || streamer.tiktok.startsWith('rtmps://')) {
      return {
        url: streamer.tiktok,
        vcodec: 'h264',
        height: 720,
        formatId: 'rtmp',
        isH264: true,
        title: streamer.name,
        resolvedAt: new Date(),
      };
    }

    const handle = normalizeHandle(streamer.tiktok);
    const session = this.deps.sessionFor?.(streamer);
    const sessionKey = this.cacheSessionKey(session);
    const rememberResolved = (resolved: ResolvedStream): ResolvedStream => {
      if (handle) {
        this.roomCache.rememberStream(handle, streamer.quality, sessionKey, resolved);
      }
      return resolved;
    };

    if (!options?.bypassUriCache && handle && this.uriCacheMinutes > 0) {
      const cached = this.roomCache.getStream(
        handle,
        streamer.quality,
        sessionKey,
        this.uriCacheMinutes,
      );
      if (cached) {
        this.deps.logger.info(
          {
            streamer: streamer.id,
            source: 'uri-cache',
            height: cached.height,
            vcodec: cached.vcodec,
            title: cached.title,
          },
          'Stream-URL aus Live-URI-Cache geladen',
        );
        return cached;
      }
    }

    // Fast-path when roomId is already known (from OnlineMonitor, Webcast, or prior resolve):
    // query webcast.tiktok.com directly without touching Akamai-protected www.tiktok.com or yt-dlp.
    if (handle && !this.deps.apiLive) {
      const knownRoomId = this.roomCache.getRoomId(handle);
      if (knownRoomId) {
        try {
          const direct = await this.resolveViaWebcastRoom(streamer, knownRoomId, session);
          return rememberResolved(direct);
        } catch (error) {
          if (error instanceof StreamerOfflineError) {
            this.roomCache.invalidateHandle(handle);
          } else {
            this.deps.logger.debug(
              {
                streamer: streamer.id,
                roomId: knownRoomId,
                err: error instanceof Error ? error.message : String(error),
              },
              'Direkt-Webcast-Auflösung fehlgeschlagen – nutze Standard-Auflösung',
            );
          }
        }
      }
    }

    // If yt-dlp recently hit HTTP 403 (or Akamai WAF cooldown is active), try
    // Node fetch/API-Live first so we do not hammer www.tiktok.com with Python urllib.
    if (!this.deps.apiLive && (this.ytDlp403Until > Date.now() || this.roomCache.isWafBlocked())) {
      try {
        return rememberResolved(await this.resolveViaApiLive(streamer));
      } catch (apiError) {
        if (apiError instanceof StreamerOfflineError && handle) {
          this.roomCache.invalidateHandle(handle);
          throw apiError;
        }
        if (apiError instanceof ResolveError && /HTTP 403|HTTP 429|WAF/i.test(apiError.message)) {
          throw apiError;
        }
      }
    }

    try {
      const resolved = await this.resolveWithYtDlp(streamer);
      this.ytDlp403Until = 0;
      return rememberResolved(resolved);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (/HTTP Error 403|403:\s*Forbidden|HTTP Error 429/i.test(errMsg)) {
        this.ytDlp403Until = Date.now() + 3 * 60_000;
        this.roomCache.markWafBlocked(3 * 60_000);
      }
      this.deps.logger.warn(
        { streamer: streamer.id, err: errMsg },
        'yt-dlp-Auflösung fehlgeschlagen – versuche TikTok-Live-API',
      );
      try {
        const fallback = await (this.deps.apiLive ?? ((item) => this.resolveViaApiLive(item)))(
          streamer,
        );
        return rememberResolved(fallback);
      } catch (fallbackError) {
        if (fallbackError instanceof StreamerOfflineError && handle) {
          this.roomCache.invalidateHandle(handle);
        }
        // Prefer the fallback error when it carries a more useful reason
        // (e.g. "live but no stream URL without a valid login").
        if (
          fallbackError instanceof ResolveError &&
          !/keine Daten|nicht ausgeführt|kein gültiges JSON/i.test(fallbackError.message)
        ) {
          throw fallbackError;
        }
        throw error;
      }
    }
  }

  private async resolveViaWebcastRoom(
    streamer: StreamerConfig,
    roomId: string,
    session?: { cookieFile: string | null; cookieHeader: string | null },
  ): Promise<ResolvedStream> {
    const handle = normalizeHandle(streamer.tiktok);
    const { cookieHeader } = this.getSessionCookie(session);

    const attempt = async (cookie: string | null, authenticated: boolean): Promise<ResolvedStream> => {
      const fetched = await fetchWebcastRoomInfoPayload({
        handle,
        roomId,
        cookie,
        userAgent: this.deps.media.sourceUserAgent,
        timeoutMs: 6_000,
      });
      if (!fetched.ok || !fetched.payload) {
        throw new ResolveError(
          fetched.status
            ? `TikTok Webcast antwortete mit HTTP ${fetched.status}`
            : 'TikTok Webcast nicht erreichbar',
        );
      }
      if (!authenticated && this.cookieMode === 'fallback' && cookieHeader && payloadIsAgeRestricted(fetched.payload)) {
        throw new ResolveError('TikTok meldet einen 18+-Raum – Login-Session als Fallback erforderlich');
      }
      const parsed = parseApiLivePayload(fetched.payload, streamer.quality);
      this.roomCache.rememberRoomId(handle, fetched.roomId ?? roomId);
      this.deps.logger.info(
        {
          streamer: streamer.id,
          source: 'tiktok-webcast-room',
          roomId: fetched.roomId ?? roomId,
          height: parsed.height,
          vcodec: parsed.vcodec,
          h264: parsed.isH264,
          authenticated,
        },
        'Stream-URL direkt über TikTok-Webcast-Room aufgelöst',
      );
      return {
        url: parsed.url,
        vcodec: parsed.vcodec,
        height: parsed.height,
        formatId: parsed.formatId,
        isH264: parsed.isH264,
        title: parsed.title || streamer.name,
        resolvedAt: new Date(),
      };
    };

    if (this.cookieMode === 'always') {
      return attempt(cookieHeader, Boolean(cookieHeader));
    }
    if (this.cookieMode === 'never') {
      return attempt(null, false);
    }

    try {
      return await attempt(null, false);
    } catch (error) {
      if (!cookieHeader || !isCookieFallbackError(error)) {
        throw error;
      }
      this.deps.logger.info(
        { streamer: streamer.id, source: 'tiktok-webcast-room', reason: error instanceof Error ? error.message : String(error) },
        'Anonyme Webcast-Auflösung benötigt Session – wiederhole mit TikTok-Cookie',
      );
      return attempt(cookieHeader, true);
    }
  }

  private async resolveViaApiLive(streamer: StreamerConfig): Promise<ResolvedStream> {
    const handle = normalizeHandle(streamer.tiktok);
    const session = this.deps.sessionFor?.(streamer);
    const { cookieHeader } = this.getSessionCookie(session);

    const attempt = async (cookie: string | null, authenticated: boolean): Promise<ResolvedStream> => {
      const canFallbackToCookie =
        !authenticated && this.cookieMode === 'fallback' && Boolean(cookieHeader);
      const fetched = await fetchTikTokRoomPayload({
        handle,
        cookie,
        userAgent: this.deps.media.sourceUserAgent,
        timeoutMs: 6_000,
        skipInvalidate: canFallbackToCookie,
        roomCache: this.roomCache,
      });
      if (!fetched.ok || !fetched.payload) {
        if (fetched.wafBlocked) {
          throw new ResolveError(
            `TikTok WAF/Bot-Schutz blockiert die Anfrage (HTTP ${fetched.status || 200})`,
          );
        }
        throw new ResolveError(
          fetched.status
            ? fetched.status === 200
              ? 'TikTok Live-API lieferte keine Daten (HTTP 200)'
              : `TikTok Live-API antwortete mit HTTP ${fetched.status}`
            : 'TikTok Live-API nicht erreichbar',
        );
      }
      if (canFallbackToCookie && payloadIsAgeRestricted(fetched.payload)) {
        throw new ResolveError('TikTok meldet einen 18+-Raum – Login-Session als Fallback erforderlich');
      }

      const parsed = parseApiLivePayload(fetched.payload, streamer.quality);
      this.deps.logger.info(
        {
          streamer: streamer.id,
          source: 'tiktok-api-live',
          height: parsed.height,
          vcodec: parsed.vcodec,
          h264: parsed.isH264,
          authenticated,
        },
        'Stream-URL über TikTok-Live-API aufgelöst',
      );
      return {
        url: parsed.url,
        vcodec: parsed.vcodec,
        height: parsed.height,
        formatId: parsed.formatId,
        isH264: parsed.isH264,
        title: parsed.title || streamer.name,
        resolvedAt: new Date(),
      };
    };

    if (this.cookieMode === 'always') {
      return attempt(cookieHeader, Boolean(cookieHeader));
    }
    if (this.cookieMode === 'never') {
      return attempt(null, false);
    }

    try {
      return await attempt(null, false);
    } catch (error) {
      if (!cookieHeader || !shouldRetryApiLiveWithCookie(error)) {
        throw error;
      }
      this.deps.logger.info(
        { streamer: streamer.id, source: 'tiktok-api-live', reason: error instanceof Error ? error.message : String(error) },
        'Anonyme Live-API-Auflösung benötigt Session – wiederhole mit TikTok-Cookie',
      );
      return attempt(cookieHeader, true);
    }
  }

  private async resolveWithYtDlp(streamer: StreamerConfig): Promise<ResolvedStream> {
    const session = this.deps.sessionFor?.(streamer);
    const { cookieFile } = this.getSessionCookie(session);
    const hasCookiesFile = Boolean(cookieFile && existsSync(cookieFile) && statSync(cookieFile).size > 0);

    const attempt = async (cookiesFileArg: string, authenticated: boolean): Promise<ResolvedStream> => {
      const args = buildResolveArgs(streamer, {
        cookiesFile: cookiesFileArg,
        media: this.deps.media,
      });
      this.deps.logger.info(
        { streamer: streamer.id, url: args[args.length - 1], authenticated },
        'TikTok-Stream wird aufgelöst',
      );
      const result = await (this.deps.runner ?? runCommand)(this.deps.media.ytdlpBin, args, {
        timeoutMs: this.deps.media.ytdlpTimeoutSeconds * 1000,
        logger: this.deps.logger,
        redact: this.deps.redact,
        maxOutputBytes: 16 * 1024 * 1024,
      }).catch((error: unknown) => {
        throw new ResolveError(
          `yt-dlp konnte nicht ausgeführt werden: ${error instanceof Error ? error.message : String(error)}`,
        );
      });

      if (result.code !== 0) {
        const output = `${result.stderr}\n${result.stdout}`;
        if (looksOffline(output)) {
          throw new StreamerOfflineError(`@${streamer.tiktok} ist aktuell nicht live`);
        }
        const detail = this.deps.redact
          ? this.deps.redact(output.trim().slice(-1200))
          : output.trim().slice(-1200);
        throw new ResolveError(
          `yt-dlp konnte den Stream nicht auflösen: ${detail || `Exit-Code ${result.code}`}`,
        );
      }

      let info: TikTokInfo;
      try {
        info = JSON.parse(result.stdout) as TikTokInfo;
      } catch {
        throw new ResolveError('yt-dlp lieferte kein gültiges JSON');
      }

      if (info.is_live === false || info.live_status === 'not_started') {
        throw new StreamerOfflineError(`@${streamer.tiktok} ist aktuell nicht live`);
      }

      const ytRoomId = (info as { id?: unknown }).id;
      if (typeof ytRoomId === 'string' && /^\d{10,}$/.test(ytRoomId)) {
        this.roomCache.rememberRoomId(normalizeHandle(streamer.tiktok), ytRoomId);
      }

      const format = (() => {
        try {
          return selectFormat(info, { quality: streamer.quality });
        } catch (error) {
          throw new ResolveError(
            `Kein nutzbares Stream-Format gefunden: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })();
      this.deps.logger.info(
        {
          streamer: streamer.id,
          height: format.height,
          vcodec: format.vcodec,
          h264: format.isH264,
          title: info.title,
          authenticated,
        },
        'Stream-URL aufgelöst',
      );
      return {
        url: format.url,
        vcodec: format.vcodec,
        height: format.height,
        formatId: format.formatId,
        isH264: format.isH264,
        title: info.title ?? streamer.name,
        resolvedAt: new Date(),
      };
    };

    if (this.cookieMode === 'always') {
      return attempt(cookieFile, hasCookiesFile);
    }
    if (this.cookieMode === 'never') {
      return attempt('', false);
    }

    try {
      return await attempt('', false);
    } catch (error) {
      if (!hasCookiesFile || !isCookieFallbackError(error)) {
        throw error;
      }
      this.deps.logger.info(
        { streamer: streamer.id, source: 'yt-dlp', reason: error instanceof Error ? error.message : String(error) },
        'Anonyme yt-dlp-Auflösung benötigt Session – wiederhole mit TikTok-Cookie',
      );
      return attempt(cookieFile, true);
    }
  }
}
