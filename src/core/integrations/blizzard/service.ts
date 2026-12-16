import type { Logger } from 'pino';
import type { Settings } from '../../config/schema.js';

export type BlizzardRegion = 'eu' | 'us' | 'kr' | 'tw';

export interface BlizzardCharacterStats {
  health: number | null;
  power: number | null;
  power_type: string | null;
  stamina: number | null;
  strength: number | null;
  agility: number | null;
  intellect: number | null;
  armor: number | null;
  crit_pct: number | null;
  haste_pct: number | null;
  mastery_pct: number | null;
  versatility_pct: number | null;
  attack_power: number | null;
  spell_power: number | null;
}

export interface BlizzardCharacterData {
  name: string;
  surname: string;
  full_name: string;
  level: number | null;
  race: string | null;
  class_name: string | null;
  class_id: number | null;
  spec: string | null;
  guild: string | null;
  faction: string | null;
  equipped_ilvl: number | null;
  average_ilvl: number | null;
  achievement_points: number | null;
  honorable_kills: number | null;
  avatar_url: string | null;
  bust_url: string | null;
  render_url: string | null;
  last_login_at: string | null;
  stats: BlizzardCharacterStats;
}

export interface BlizzardCharacterSnapshot {
  status: 'disabled' | 'unconfigured' | 'ok' | 'not_found' | 'error';
  stale: boolean;
  region: BlizzardRegion;
  namespace: string;
  slug: string;
  fetched_at: string | null;
  error: string | null;
  character: BlizzardCharacterData | null;
}

export function slugifyForeverPart(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function buildForeverCharacterSlug(name: string, surname: string): string {
  const cleanName = slugifyForeverPart(name);
  const cleanSurname = slugifyForeverPart(surname);
  if (!cleanName) return '';
  if (cleanSurname) return `${cleanName}-${cleanSurname}`;
  return cleanName;
}

export function resolveBlizzardNamespace(
  region: BlizzardRegion,
  configured?: string | null,
): string {
  const trimmed = (configured ?? '').trim();
  return trimmed || `profile-forever-${region}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(value: unknown): string | null {
  if (typeof value === 'string') {
    const t = value.trim();
    return t || null;
  }
  const rec = asRecord(value);
  if (!rec) return null;
  if (typeof rec.name === 'string' && rec.name.trim()) return rec.name.trim();
  if (typeof rec.de_DE === 'string' && rec.de_DE.trim()) return rec.de_DE.trim();
  if (typeof rec.en_US === 'string' && rec.en_US.trim()) return rec.en_US.trim();
  return null;
}

function pickNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const rec = asRecord(value);
  if (!rec) return null;
  for (const key of ['effective', 'rating_normalized', 'value', 'base']) {
    const n = rec[key];
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return null;
}

function pickTimestampIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return null;
}

export function parseForeverStatistics(raw: unknown): BlizzardCharacterStats {
  const rec = asRecord(raw) ?? {};
  const meleeCrit = pickNumber(rec.melee_crit);
  const spellCrit = pickNumber(rec.spell_crit);
  const rangedCrit = pickNumber(rec.ranged_crit);
  const critPct = meleeCrit ?? spellCrit ?? rangedCrit ?? pickNumber(rec.crit);

  const meleeHaste = pickNumber(rec.melee_haste);
  const spellHaste = pickNumber(rec.spell_haste);
  const rangedHaste = pickNumber(rec.ranged_haste);
  const hastePct = meleeHaste ?? spellHaste ?? rangedHaste ?? pickNumber(rec.haste);

  return {
    health: pickNumber(rec.health),
    power: pickNumber(rec.power),
    power_type: pickString(rec.power_type),
    stamina: pickNumber(rec.stamina),
    strength: pickNumber(rec.strength),
    agility: pickNumber(rec.agility),
    intellect: pickNumber(rec.intellect),
    armor: pickNumber(rec.armor),
    crit_pct: critPct,
    haste_pct: hastePct,
    mastery_pct: pickNumber(rec.mastery),
    versatility_pct: pickNumber(rec.versatility),
    attack_power: pickNumber(rec.attack_power),
    spell_power: pickNumber(rec.spell_power),
  };
}

export function parseForeverMedia(raw: unknown): {
  avatar_url: string | null;
  bust_url: string | null;
  render_url: string | null;
} {
  const rec = asRecord(raw) ?? {};
  let avatarUrl = typeof rec.avatar_url === 'string' ? rec.avatar_url : null;
  let bustUrl = typeof rec.bust_url === 'string' ? rec.bust_url : null;
  const fallbackRender = typeof rec.render_url === 'string' ? rec.render_url : null;
  let mainRawUrl: string | null = null;
  let mainUrl: string | null = null;
  const assets = Array.isArray(rec.assets) ? rec.assets : [];
  for (const item of assets) {
    const entry = asRecord(item);
    if (!entry || typeof entry.value !== 'string') continue;
    if (entry.key === 'avatar' && !avatarUrl) avatarUrl = entry.value;
    else if ((entry.key === 'inset' || entry.key === 'bust') && !bustUrl) bustUrl = entry.value;
    else if (entry.key === 'main-raw' && !mainRawUrl) mainRawUrl = entry.value;
    else if (entry.key === 'main' && !mainUrl) mainUrl = entry.value;
  }
  return {
    avatar_url: avatarUrl,
    bust_url: bustUrl,
    render_url: mainRawUrl ?? mainUrl ?? fallbackRender,
  };
}

export function parseForeverCharacterPayload(params: {
  summary: unknown;
  statistics?: unknown;
  media?: unknown;
  equipment?: unknown;
  fallbackName?: string;
  fallbackSurname?: string;
}): BlizzardCharacterData {
  const s = asRecord(params.summary) ?? {};
  const name = pickString(s.name) ?? (params.fallbackName?.trim() || 'Unbekannt');
  const surname = pickString(s.surname) ?? (params.fallbackSurname?.trim() || '');
  const fullName = surname ? `${name} ${surname}` : name;

  const classRec = asRecord(s.character_class);
  const className = pickString(s.character_class);
  const classId = typeof classRec?.id === 'number' && Number.isFinite(classRec.id) ? classRec.id : null;

  const equipRec = asRecord(params.equipment);
  const equipItems = Array.isArray(equipRec?.equipped_items) ? equipRec.equipped_items : [];
  let computedIlvl: number | null = null;
  if (equipItems.length > 0) {
    let sum = 0;
    let count = 0;
    for (const item of equipItems) {
      const rec = asRecord(item);
      const lvl = pickNumber(rec?.level);
      if (lvl !== null && lvl > 0) {
        sum += lvl;
        count += 1;
      }
    }
    if (count > 0) computedIlvl = Math.round(sum / count);
  }

  const media = parseForeverMedia(params.media);

  return {
    name,
    surname,
    full_name: fullName,
    level: pickNumber(s.level),
    race: pickString(s.race),
    class_name: className,
    class_id: classId,
    spec: pickString(s.active_spec),
    guild: pickString(s.guild),
    faction: pickString(s.faction),
    equipped_ilvl: pickNumber(s.equipped_item_level) ?? computedIlvl,
    average_ilvl: pickNumber(s.average_item_level),
    achievement_points: pickNumber(s.achievement_points),
    honorable_kills: pickNumber(s.honorable_kills),
    avatar_url: media.avatar_url,
    bust_url: media.bust_url,
    render_url: media.render_url,
    last_login_at: pickTimestampIso(s.last_login_timestamp),
    stats: parseForeverStatistics(params.statistics),
  };
}

export interface BlizzardServiceOptions {
  settings: Settings;
  logger: Logger;
  onUpdate?: (snapshot: BlizzardCharacterSnapshot) => void;
  fetchImpl?: typeof fetch;
}

/**
 * Polls the Blizzard Battle.net Profile API for a WoW: Forever character
 * (`profile-forever-{region}`, realmless `{name}-{surname}` slug) using
 * OAuth client credentials and caches the last valid character snapshot.
 */
export class BlizzardService {
  private settings: Settings['blizzard'];
  private readonly logger: Logger;
  private readonly onUpdate?: (snapshot: BlizzardCharacterSnapshot) => void;
  private readonly fetchImpl: typeof fetch;
  private timer?: NodeJS.Timeout;
  private inFlight: Promise<BlizzardCharacterSnapshot> | null = null;
  private accessToken: string | null = null;
  private tokenExpiresAtMs = 0;
  private tokenCredentialKey = '';
  private snapshot: BlizzardCharacterSnapshot;
  private lastConfigKey = '';

  constructor(options: BlizzardServiceOptions) {
    this.settings = options.settings.blizzard;
    this.logger = options.logger;
    this.onUpdate = options.onUpdate;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.lastConfigKey = this.configIdentityKey(this.settings);
    this.snapshot = this.initialSnapshot(this.settings);
  }

  private configIdentityKey(cfg: Settings['blizzard']): string {
    const slug = buildForeverCharacterSlug(cfg.character_name, cfg.character_surname);
    const ns = resolveBlizzardNamespace(cfg.region, cfg.namespace);
    return `${cfg.region}|${ns}|${slug}`;
  }

  private initialSnapshot(cfg: Settings['blizzard']): BlizzardCharacterSnapshot {
    const slug = buildForeverCharacterSlug(cfg.character_name, cfg.character_surname);
    const namespace = resolveBlizzardNamespace(cfg.region, cfg.namespace);
    const hasCreds = Boolean(cfg.client_id.trim() && cfg.client_secret.trim());
    return {
      status: !cfg.enabled ? 'disabled' : !slug || !hasCreds ? 'unconfigured' : 'error',
      stale: false,
      region: cfg.region,
      namespace,
      slug,
      fetched_at: null,
      error: null,
      character: null,
    };
  }

  get(): BlizzardCharacterSnapshot {
    return this.snapshot;
  }

  start(): void {
    this.stop();
    if (!this.canPoll()) return;
    void this.refresh();
    const intervalMs = Math.max(30, this.settings.interval || 120) * 1000;
    this.timer = setInterval(() => {
      void this.refresh();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  updateSettings(nextSettings: Settings): void {
    const nextCfg = nextSettings.blizzard;
    const prevKey = this.lastConfigKey;
    const nextKey = this.configIdentityKey(nextCfg);
    const wasRunning = Boolean(this.timer);
    const credsChanged =
      nextCfg.client_id !== this.settings.client_id ||
      nextCfg.client_secret !== this.settings.client_secret;
    const intervalChanged = nextCfg.interval !== this.settings.interval;
    const enabledChanged = nextCfg.enabled !== this.settings.enabled;

    this.settings = nextCfg;
    this.lastConfigKey = nextKey;

    if (credsChanged) {
      this.accessToken = null;
      this.tokenExpiresAtMs = 0;
      this.tokenCredentialKey = '';
    }

    if (!nextCfg.enabled) {
      this.stop();
      this.publish({
        ...this.initialSnapshot(nextCfg),
        status: 'disabled',
      });
      return;
    }

    if (prevKey !== nextKey || !this.canPoll()) {
      this.publish(this.initialSnapshot(nextCfg));
    }

    if (enabledChanged || intervalChanged || prevKey !== nextKey || credsChanged || !wasRunning) {
      this.start();
    }
  }

  private canPoll(): boolean {
    const cfg = this.settings;
    if (!cfg.enabled) return false;
    const slug = buildForeverCharacterSlug(cfg.character_name, cfg.character_surname);
    return Boolean(slug && cfg.client_id.trim() && cfg.client_secret.trim());
  }

  private publish(next: BlizzardCharacterSnapshot): BlizzardCharacterSnapshot {
    this.snapshot = next;
    this.onUpdate?.(next);
    return next;
  }

  async refresh(): Promise<BlizzardCharacterSnapshot> {
    if (this.inFlight) return this.inFlight;
    const run = this.executeRefresh().finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  private async ensureAccessToken(forceRefresh = false): Promise<string> {
    const clientId = this.settings.client_id.trim();
    const clientSecret = this.settings.client_secret.trim();
    const credKey = `${clientId}:${clientSecret.length}`;
    if (
      !forceRefresh &&
      this.accessToken &&
      this.tokenCredentialKey === credKey &&
      Date.now() < this.tokenExpiresAtMs - 60_000
    ) {
      return this.accessToken;
    }

    const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
    const response = await this.fetchImpl('https://oauth.battle.net/token', {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      throw new Error(`Battle.net OAuth fehlgeschlagen (HTTP ${response.status})`);
    }
    const json = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof json.access_token !== 'string' || !json.access_token) {
      throw new Error('Battle.net OAuth lieferte keinen Access-Token');
    }
    const expiresSec =
      typeof json.expires_in === 'number' && Number.isFinite(json.expires_in)
        ? json.expires_in
        : 3600;
    this.accessToken = json.access_token;
    this.tokenExpiresAtMs = Date.now() + expiresSec * 1000;
    this.tokenCredentialKey = credKey;
    return json.access_token;
  }

  private async fetchEndpoint(url: string, token: string): Promise<Response> {
    return this.fetchImpl(url, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });
  }

  private async fetchOptionalJson(url: string, token: string): Promise<unknown> {
    try {
      const res = await this.fetchEndpoint(url, token);
      if (!res.ok) return null;
      return (await res.json()) as unknown;
    } catch {
      return null;
    }
  }

  private async executeRefresh(): Promise<BlizzardCharacterSnapshot> {
    const cfg = this.settings;
    const region = cfg.region;
    const namespace = resolveBlizzardNamespace(region, cfg.namespace);
    const slug = buildForeverCharacterSlug(cfg.character_name, cfg.character_surname);

    if (!cfg.enabled) {
      return this.publish({
        ...this.initialSnapshot(cfg),
        status: 'disabled',
      });
    }
    if (!slug || !cfg.client_id.trim() || !cfg.client_secret.trim()) {
      return this.publish({
        ...this.initialSnapshot(cfg),
        status: 'unconfigured',
        error: 'Client-ID, Client-Secret oder WoW-Forever-Charakter fehlt',
      });
    }

    const base = `https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}`;
    const qs = `namespace=${encodeURIComponent(namespace)}&locale=de_DE`;

    try {
      let token = await this.ensureAccessToken(false);
      let summaryRes = await this.fetchEndpoint(`${base}?${qs}`, token);
      if (summaryRes.status === 401) {
        token = await this.ensureAccessToken(true);
        summaryRes = await this.fetchEndpoint(`${base}?${qs}`, token);
      }

      if (summaryRes.status === 404) {
        const message =
          'WoW-Forever-Charakter nicht gefunden (Hinweis: Forever-Charaktere erscheinen laut Blizzard erst ab Level 10 nach einem Logout)';
        return this.publish({
          status: 'not_found',
          stale: Boolean(this.snapshot.character),
          region,
          namespace,
          slug,
          fetched_at: this.snapshot.fetched_at,
          error: message,
          character: this.snapshot.character,
        });
      }

      if (!summaryRes.ok) {
        throw new Error(`Blizzard API antwortete mit HTTP ${summaryRes.status}`);
      }

      const summaryJson = (await summaryRes.json()) as unknown;
      const [statsRes, mediaRes, equipRes] = await Promise.allSettled([
        this.fetchOptionalJson(`${base}/statistics?${qs}`, token),
        this.fetchOptionalJson(`${base}/character-media?${qs}`, token),
        this.fetchOptionalJson(`${base}/equipment?${qs}`, token),
      ]);

      const character = parseForeverCharacterPayload({
        summary: summaryJson,
        statistics: statsRes.status === 'fulfilled' ? statsRes.value : null,
        media: mediaRes.status === 'fulfilled' ? mediaRes.value : null,
        equipment: equipRes.status === 'fulfilled' ? equipRes.value : null,
        fallbackName: cfg.character_name,
        fallbackSurname: cfg.character_surname,
      });

      return this.publish({
        status: 'ok',
        stale: false,
        region,
        namespace,
        slug,
        fetched_at: new Date().toISOString(),
        error: null,
        character,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn({ region, namespace, slug, err: message }, 'Blizzard API Abruf fehlgeschlagen');
      return this.publish({
        status: 'error',
        stale: Boolean(this.snapshot.character),
        region,
        namespace,
        slug,
        fetched_at: this.snapshot.fetched_at,
        error: message,
        character: this.snapshot.character,
      });
    }
  }
}
