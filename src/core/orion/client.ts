import { normalizeHandle } from '../../utils/format.js';

const DEFAULT_ORIGIN = 'https://orion.positronium.dev';

export function isRetiredTrackerUrl(raw: string): boolean {
  try {
    const { hostname, pathname } = new URL(raw);
    return hostname === 'track.positronium.dev' ||
      (hostname === 'positronium.dev' && pathname.startsWith('/track/'));
  } catch {
    return false;
  }
}

export function isOrionUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.hostname === 'orion.positronium.dev' || url.pathname === '/v1' ||
      url.pathname.startsWith('/v1/');
  } catch {
    return false;
  }
}

interface OrionStreamer {
  id: string;
  handle: string;
  active: boolean;
  live_status: 'live' | 'offline' | 'unknown';
}

interface OrionSession {
  id: string;
  status: string;
  first_seen_at: string;
  room_id: string;
}

export interface OrionEvent {
  cursor: string;
  message_id: string | null;
  occurred_at: string | null;
  received_at: string;
  history: boolean;
  data: Record<string, unknown> & {
    user?: { uniqueId?: string; nickname?: string };
    deltaDiamonds?: number;
    deltaRepeatCount?: number;
  };
}

interface EventPage {
  items: OrionEvent[];
  next_cursor: string;
}

const streamerLists = new Map<string, { expires: number; pending: Promise<OrionStreamer[]> }>();
const retryAt = new Map<string, number>();

export class OrionClient {
  private readonly origin: string;
  private readonly token: string;

  constructor(source: string, key: string) {
    const explicit = isOrionUrl(source);
    const defaultOrigin = new URL(process.env.RELAY_ORION_URL || DEFAULT_ORIGIN).origin;
    this.origin = explicit ? new URL(source).origin : defaultOrigin;
    this.token = (explicit || !source.trim() ? key.trim() : '') ||
      (this.origin === defaultOrigin ? process.env.RELAY_ORION_TOKEN?.trim() : '') || '';
    if (!this.origin.startsWith('https://') || !this.token) {
      throw new Error('Orion benötigt eine HTTPS-URL und einen API-Key');
    }
  }

  private async get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    if ((retryAt.get(this.origin) ?? 0) > Date.now()) throw new Error('Orion HTTP 429');
    const url = new URL(path, this.origin);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${this.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 429) retryAt.set(this.origin, Date.now() + 60_000);
    if (!response.ok) throw new Error(`Orion HTTP ${response.status}`);
    return (await response.json()) as T;
  }

  streamers(): Promise<OrionStreamer[]> {
    const cacheKey = `${this.origin}/${this.token}`;
    const now = Date.now();
    const cached = streamerLists.get(cacheKey);
    if (cached && cached.expires > now) return cached.pending;
    for (const [key, entry] of streamerLists) {
      if (entry.expires <= now) streamerLists.delete(key);
    }
    const pending = this.list<OrionStreamer>('/v1/streamers').catch((error: unknown) => {
      if (streamerLists.get(cacheKey)?.pending === pending) streamerLists.delete(cacheKey);
      throw error;
    });
    streamerLists.set(cacheKey, { expires: now + 10_000, pending });
    return pending;
  }

  private async list<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
    const result: T[] = [];
    for (let offset = 0; offset <= 1_000_000; offset += 100) {
      const page = await this.get<T[]>(path, { ...query, offset: String(offset) });
      result.push(...page);
      if (page.length < 100) return result;
    }
    throw new Error('Orion: Paginierungsgrenze erreicht');
  }

  async activeSession(handle: string): Promise<OrionSession | undefined> {
    const streamer = (await this.streamers()).find((item) => item.handle === normalizeHandle(handle));
    if (!streamer?.active || streamer.live_status !== 'live') return;
    const sessions = await this.get<OrionSession[]>('/v1/sessions', {
      streamerId: streamer.id, limit: '1',
    });
    return sessions.find((session) => session.status === 'live');
  }

  events(session: OrionSession, type: string, cursor?: string): Promise<EventPage> {
    return this.get(`/v1/sessions/${encodeURIComponent(session.id)}/events`, {
      type, limit: '100', order: cursor === undefined ? 'desc' : 'asc', cursor: cursor ?? '0',
    });
  }

  async earnings(handle: string, period: string): Promise<unknown> {
    const streamer = (await this.streamers()).find((item) => item.handle === normalizeHandle(handle));
    if (!streamer) return null;
    const from = periodStart(period);
    const analytics = await this.get<{
      live: { gifts: number; gift_diamond_delta: number; recent_sessions?: OrionSession[] };
      history: { gifts: number; total_coins: string } & Record<'eur_net' | 'eur_gross' | 'usd_net' | 'usd_gross', string>;
    }>(`/v1/streamers/${encodeURIComponent(streamer.id)}/analytics`, from ? { from } : {});
    const { history, live } = analytics;
    const earlier = from ? await this.giftsBeforeCutoff(streamer.id, from) : { gifts: 0, diamonds: 0 };
    const totals = {
      gifts: Math.max(0, live.gifts - earlier.gifts),
      diamonds: Math.max(0, live.gift_diamond_delta - earlier.diamonds),
    };
    const session = live.recent_sessions?.find((item) => item.status === 'live');
    const active = session ? await this.get<{
      totals: {
        gifts: number;
        gift_diamond_delta: number;
        gift_repeat_delta: number;
        peak_viewers: number | null;
        latest_viewers: number | null;
      };
    }>(`/v1/sessions/${encodeURIComponent(session.id)}/analytics`) : null;
    return {
      period,
      active_session: session && active ? {
        id: session.id,
        started_at: session.first_seen_at,
        status: 'active',
        session_coins: active.totals.gift_diamond_delta,
        gift_events: active.totals.gifts,
        peak_viewers: active.totals.peak_viewers,
      } : null,
      streamer: {
        username: streamer.handle,
        is_live: streamer.live_status === 'unknown' ? null : streamer.live_status === 'live',
        room_id: session?.room_id,
        current_viewers: active?.totals.latest_viewers,
        total_coins: Number(history.total_coins) + totals.diamonds,
        gift_events_count: history.gifts + totals.gifts,
        ...(totals.gifts === 0 && history.gifts > 0 ? {
          eur_net: history.eur_net, eur_gross: history.eur_gross,
          usd_net: history.usd_net, usd_gross: history.usd_gross,
        } : {}),
      },
    };
  }

  // Orion filters live analytics by session overlap. Remove earlier gifts
  // from sessions that crossed the start of the selected period.
  private async giftsBeforeCutoff(streamerId: string, from: string) {
    const sessions = await this.list<OrionSession>('/v1/sessions', {
      streamerId, from, to: new Date(Date.parse(from) + 1).toISOString(), limit: '100',
    });
    const totals = { gifts: 0, diamonds: 0 };
    for (const session of sessions) {
      if (Date.parse(session.first_seen_at) >= Date.parse(from)) continue;
      let cursor = '0';
      for (;;) {
        const page = await this.get<EventPage>(`/v1/sessions/${encodeURIComponent(session.id)}/events`, {
          type: 'gift', limit: '100', order: 'desc', cursor,
        });
        for (const event of page.items) {
          if (Date.parse(event.occurred_at ?? event.received_at) >= Date.parse(from)) continue;
          totals.gifts += 1;
          totals.diamonds += event.data.deltaDiamonds ?? 0;
        }
        if (page.items.length < 100 || page.next_cursor === cursor) break;
        cursor = page.next_cursor;
      }
    }
    return totals;
  }
}

function periodStart(period: string): string | undefined {
  const now = new Date();
  if (period === 'today') {
    now.setHours(0, 0, 0, 0);
    return now.toISOString();
  }
  const days = { '24h': 1, '7d': 7, '30d': 30 }[period];
  return days ? new Date(now.getTime() - days * 86_400_000).toISOString() : undefined;
}

export class OrionEventFeed {
  private sessionId?: string;
  private cursor?: string;
  private session?: OrionSession;
  private checkSessionAt = 0;

  async poll(client: OrionClient, handle: string, type: string, replayLatest = false) {
    if (Date.now() >= this.checkSessionAt) {
      this.session = await client.activeSession(handle);
      this.checkSessionAt = Date.now() + 10_000;
    }
    const session = this.session;
    if (!session) return [];
    const cursor = this.sessionId === session.id ? this.cursor : undefined;
    const page = await client.events(session, type, cursor);
    this.sessionId = session.id;
    this.cursor = cursor === undefined ? page.items[0]?.cursor ?? '0' : page.next_cursor;
    if (cursor === undefined) return replayLatest ? page.items.reverse() : [];
    return page.items.filter((event) => !event.history);
  }
}
