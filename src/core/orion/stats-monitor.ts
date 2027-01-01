import type { Logger } from 'pino';
import { normalizeHandle } from '../../utils/format.js';
import type { Settings } from '../config/schema.js';
import { isOrionUrl, OrionClient, type OrionLiveStats } from './client.js';

function connection({ earnings, online, overlays, chat }: Settings) {
  // Select a configured pair as a unit. Never send another provider's key to Orion.
  const sources = [
    { url: earnings.source_url, key: earnings.api_key },
    ...(online.provider === 'orion' ? [{ url: online.source_url, key: online.api_key }] : []),
    { url: overlays.chat.api_url, key: overlays.chat.api_key },
    { url: chat.api_url, key: chat.api_key },
  ].filter(({ url }) => isOrionUrl(url));
  const explicit = sources.find(({ key }) => key.trim());
  if (explicit) return explicit;
  if (online.provider === 'orion' && !online.source_url.trim() && online.api_key.trim()) {
    return { url: '', key: online.api_key };
  }
  // The client resolves the server-side Orion token for the default origin only.
  return sources[0] ?? { url: '', key: '' };
}

const ORION_TOKEN_RE = /\{\{\s*orion_(?:viewers|peak|likes|chats|gifts|diamonds)\s*\}\}/i;

function layerUsesOrionStats(layer: Settings['overlays']['layers'][number]): boolean {
  if (!layer.enabled) return false;
  if (layer.kind === 'orion_stats') return true;
  return ORION_TOKEN_RE.test(layer.text) || ORION_TOKEN_RE.test(layer.subtext);
}

/** One cancellable stream of snapshots per live source, shared by all Orion layers. */
export class OrionStatsMonitor {
  private request?: AbortController;
  private timer?: NodeJS.Timeout;
  private target?: { handle: string; url: string; key: string };
  private snapshot: OrionLiveStats | null = null;

  constructor(
    private readonly logger: Logger,
    private readonly changed: () => void,
  ) {}

  get current(): OrionLiveStats | null {
    return this.snapshot;
  }

  update(settings: Settings, tiktok?: string): void {
    const handle = tiktok && normalizeHandle(tiktok);
    if (!handle || !settings.overlays.layers.some(layerUsesOrionStats)) {
      this.stop();
      return;
    }
    const { url, key } = connection(settings);
    if (this.target?.handle === handle && this.target.url === url && this.target.key === key)
      return;
    this.stop();
    this.target = { handle, url, key };
    let client: OrionClient;
    try {
      client = new OrionClient(url, key);
    } catch {
      this.logger.warn('Orion-Statistik benötigt eine HTTPS-URL und einen Orion-Key.');
      return;
    }
    this.request = new AbortController();
    const { signal } = this.request;
    const poll = async (): Promise<void> => {
      let next: OrionLiveStats | null = null;
      let delay = 15_000;
      try {
        next = await client.liveStats(handle, signal);
      } catch {
        if (signal.aborted) return;
        delay = 60_000;
        this.logger.warn('Orion-Statistik nicht verfügbar. Neuer Versuch in 60 Sekunden.');
      }
      if (signal.aborted) return;
      this.snapshot = next;
      this.changed();
      this.timer = setTimeout(() => void poll(), delay).unref();
    };
    void poll();
  }

  stop(): void {
    this.request?.abort();
    this.request = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.target = undefined;
    if (this.snapshot) {
      this.snapshot = null;
      this.changed();
    }
  }
}
