import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { normalizeHandle } from '../../utils/format.js';

const DEFAULT_ORIGIN = 'https://orion.positronium.dev';

// Only these counters may cross into the overlay worker, never the full account snapshot.
const count = z.number().int().nonnegative();
const liveStats = z.object({
  handle: z.string().transform(normalizeHandle),
  latest_viewers: count.nullable(),
  peak_viewers: count.nullable(),
  like_delta: count,
  chats: count,
  gifts: count,
  gift_diamond_delta: count,
});
export type OrionLiveStats = z.infer<typeof liveStats>;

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
  type: string;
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

type ReceiveEvent = (event: OrionEvent, replay: boolean) => void;

interface EventPage {
  items: OrionEvent[];
  next_cursor: string | null;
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

  private async get<T>(path: string, query: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
    if ((retryAt.get(this.origin) ?? 0) > Date.now()) throw new Error('Orion HTTP 429');
    const url = new URL(path, this.origin);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${this.token}` },
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
    });
    if (response.status === 429) retryAt.set(this.origin, Date.now() + 60_000);
    if (!response.ok) throw new Error(`Orion HTTP ${response.status}`);
    return (await response.json()) as T;
  }

  streamers(fresh = false): Promise<OrionStreamer[]> {
    const cacheKey = `${this.origin}/${this.token}`;
    const now = Date.now();
    const cached = streamerLists.get(cacheKey);
    if (!fresh && cached && cached.expires > now) return cached.pending;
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

  async liveStats(handle: string, signal: AbortSignal): Promise<OrionLiveStats | null> {
    const target = normalizeHandle(handle);
    if (!target) return null;
    const snapshot = await this.get<{
      generated_at: string;
      items: { handle: string; status: string; event_status: string }[];
    }>('/v1/live/snapshot', {}, signal);
    const generated = Date.parse(snapshot.generated_at);
    if (!Number.isFinite(generated) || Date.now() - generated > 45_000) return null;
    const room = snapshot.items.find((item) =>
      item.status === 'live' && item.event_status === 'connected' &&
      typeof item.handle === 'string' && normalizeHandle(item.handle) === target,
    );
    return room ? liveStats.parse(room) : null;
  }

  subscribe(handle: string, type: 'chat' | 'gift', receive: ReceiveEvent): () => void {
    const key = JSON.stringify([this.origin, this.token, normalizeHandle(handle)]);
    let feed = eventFeeds.get(key);
    if (!feed) {
      feed = new OrionEventFeed(this, normalizeHandle(handle));
      eventFeeds.set(key, feed);
    }
    const unsubscribe = feed.subscribe(type, receive);
    return () => {
      unsubscribe();
      if (feed.empty && eventFeeds.get(key) === feed) eventFeeds.delete(key);
    };
  }

  async recentEvents(session: OrionSession, signal: AbortSignal): Promise<OrionEvent[]> {
    const page = await this.get<EventPage>(`/v1/sessions/${encodeURIComponent(session.id)}/events`, {
      limit: '100', order: 'desc',
    }, signal);
    return page.items;
  }

  async streamEvents(session: OrionSession, cursor: string, signal: AbortSignal, receive: (event: OrionEvent) => void): Promise<boolean> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000).unref();
    const url = new URL(`/v1/sessions/${encodeURIComponent(session.id)}/stream`, this.origin);
    let idle: NodeJS.Timeout | undefined;
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'text/event-stream',
          authorization: `Bearer ${this.token}`,
          'last-event-id': cursor,
        },
        redirect: 'error',
        signal: AbortSignal.any([signal, controller.signal]),
      });
      clearTimeout(timeout);
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        throw new Error(`Orion SSE HTTP ${response.status}`);
      }
      idle = setTimeout(() => controller.abort(), 40_000).unref();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = '';
      let name = '';
      let data: string[] = [];
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return false;
        idle.refresh();
        pending += value;
        let newline: number;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline).replace(/\r$/, '');
          pending = pending.slice(newline + 1);
          if (line.startsWith('event:')) name = line.slice(6).trim();
          if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          if (line !== '') continue;
          if (name === 'close') return JSON.parse(data.join('\n')).reason === 'session_closed';
          if (name === 'event' && data.length) receive(JSON.parse(data.join('\n')) as OrionEvent);
          name = '';
          data = [];
        }
      }
      return false;
    } finally {
      clearTimeout(timeout);
      clearTimeout(idle);
      controller.abort();
    }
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
        if (!page.next_cursor || page.items.length < 100 || page.next_cursor === cursor) break;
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

const eventFeeds = new Map<string, OrionEventFeed>();

class OrionEventFeed {
  private readonly controller = new AbortController();
  private readonly listeners = new Set<{ type: 'chat' | 'gift'; receive: ReceiveEvent }>();
  private readonly chatHistory: OrionEvent[] = [];
  private sessionId?: string;
  private closedSessionId?: string;
  private cursor = '0';

  constructor(private readonly client: OrionClient, private readonly handle: string) {}

  get empty(): boolean {
    return this.listeners.size === 0;
  }

  subscribe(type: 'chat' | 'gift', receive: ReceiveEvent): () => void {
    const start = this.empty;
    const listener = { type, receive };
    this.listeners.add(listener);
    if (type === 'chat') for (const event of this.chatHistory) receive(event, true);
    if (start) void this.run();
    return () => {
      this.listeners.delete(listener);
      if (this.empty) this.controller.abort();
    };
  }

  private accept(event: OrionEvent, replay = false): void {
    if (event.type === 'chat') {
      this.chatHistory.push(event);
      if (this.chatHistory.length > 100) this.chatHistory.shift();
    }
    if (event.type === 'gift' && (event.history || replay)) return;
    for (const listener of this.listeners) {
      if (listener.type === event.type) listener.receive(event, replay || event.history);
    }
  }

  private async run(): Promise<void> {
    const { signal } = this.controller;
    let backoff = 5_000;
    while (!signal.aborted) {
      let delay = 15_000;
      try {
        const session = await this.client.activeSession(this.handle);
        if (signal.aborted) return;
        if (session && session.id !== this.closedSessionId) {
          if (session.id !== this.sessionId) {
            const recent = await this.client.recentEvents(session, signal);
            if (signal.aborted) return;
            this.sessionId = session.id;
            this.cursor = recent[0]?.cursor ?? '0';
            this.chatHistory.length = 0;
            for (const event of recent.reverse()) {
              if (event.type === 'chat') this.accept(event, true);
            }
          }
          if (await this.client.streamEvents(session, this.cursor, signal, (event) => {
            if (signal.aborted || BigInt(event.cursor) <= BigInt(this.cursor)) return;
            this.cursor = event.cursor;
            backoff = 5_000;
            this.accept(event);
          })) {
            this.closedSessionId = session.id;
            this.chatHistory.length = 0;
          } else {
            delay = backoff;
            backoff = Math.min(60_000, backoff * 2);
          }
        }
      } catch {
        delay = backoff;
        backoff = Math.min(60_000, backoff * 2);
      }
      await sleep(delay, undefined, { signal, ref: false }).catch(() => undefined);
    }
  }
}
