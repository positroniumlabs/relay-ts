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

export interface BlizzardProfessionEntry {
  name: string;
  skill_points: number | null;
  max_skill_points: number | null;
  primary: boolean;
}

export interface BlizzardEquipmentItem {
  slot: string;
  slot_name: string | null;
  name: string;
  quality: string | null;
  item_level: number | null;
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
  talents: string | null;
  guild: string | null;
  faction: string | null;
  ruleset: string | null;
  title: string | null;
  title_display: string | null;
  equipped_ilvl: number | null;
  average_ilvl: number | null;
  achievement_points: number | null;
  honorable_kills: number | null;
  professions: BlizzardProfessionEntry[];
  professions_summary: string | null;
  weapon: string | null;
  offhand: string | null;
  gear_summary: string | null;
  equipped_items: BlizzardEquipmentItem[];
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

export function parseForeverProfessions(raw: unknown): {
  professions: BlizzardProfessionEntry[];
  summary: string | null;
} {
  const rec = asRecord(raw);
  if (!rec) return { professions: [], summary: null };

  const entries: BlizzardProfessionEntry[] = [];
  const collect = (list: unknown, primary: boolean) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const pRec = asRecord(item);
      if (!pRec) continue;
      const name = pickString(pRec.profession) ?? pickString(pRec.name);
      if (!name) continue;
      let skill = pickNumber(pRec.skill_points);
      let maxSkill = pickNumber(pRec.max_skill_points);
      const tiers = Array.isArray(pRec.tiers) ? pRec.tiers : [];
      if (tiers.length > 0) {
        // Pick latest/highest-cap tier
        let chosen: Record<string, unknown> | null = null;
        for (const t of tiers) {
          const tRec = asRecord(t);
          if (!tRec) continue;
          const cap = pickNumber(tRec.max_skill_points) ?? 0;
          const curCap = chosen ? (pickNumber(chosen.max_skill_points) ?? 0) : -1;
          if (cap >= curCap) chosen = tRec;
        }
        if (chosen) {
          skill = pickNumber(chosen.skill_points) ?? skill;
          maxSkill = pickNumber(chosen.max_skill_points) ?? maxSkill;
        }
      }
      entries.push({
        name,
        skill_points: skill,
        max_skill_points: maxSkill,
        primary,
      });
    }
  };

  if (Array.isArray(rec.primaries) || Array.isArray(rec.secondaries)) {
    collect(rec.primaries, true);
    collect(rec.secondaries, false);
  } else {
    collect(rec.professions, true);
  }

  const displayList = entries.some((e) => e.primary)
    ? entries.filter((e) => e.primary).slice(0, 2)
    : entries.slice(0, 2);
  const parts = displayList.map((e) => {
    if (e.skill_points !== null && e.max_skill_points !== null) {
      return `${e.name} ${e.skill_points}/${e.max_skill_points}`;
    }
    if (e.skill_points !== null) {
      return `${e.name} ${e.skill_points}`;
    }
    return e.name;
  });

  return {
    professions: entries,
    summary: parts.length > 0 ? parts.join(' · ') : null,
  };
}

export function parseForeverSpecializations(raw: unknown): {
  spec: string | null;
  talents: string | null;
} {
  const rec = asRecord(raw);
  if (!rec) return { spec: null, talents: null };

  let detectedSpec = pickString(rec.active_specialization) ?? pickString(rec.active_spec);
  let talentsLabel: string | null = null;

  const groups = Array.isArray(rec.specialization_groups) ? rec.specialization_groups : [];
  let activeGroup: Record<string, unknown> | null = null;
  for (const g of groups) {
    const gRec = asRecord(g);
    if (!gRec) continue;
    if (gRec.is_active === true) {
      activeGroup = gRec;
      break;
    }
    if (!activeGroup) activeGroup = gRec;
  }

  const groupSpec = activeGroup ? pickString(activeGroup.specialization) : null;
  if (!detectedSpec && groupSpec) detectedSpec = groupSpec;

  const treeList =
    (activeGroup && Array.isArray(activeGroup.specializations) ? activeGroup.specializations : null) ??
    (activeGroup && Array.isArray(activeGroup.talent_trees) ? activeGroup.talent_trees : null) ??
    (Array.isArray(rec.specializations) ? rec.specializations : null) ??
    (Array.isArray(rec.talent_trees) ? rec.talent_trees : null);

  if (treeList && treeList.length > 0) {
    const pts: number[] = [];
    let bestTreeName: string | null = null;
    let bestTreePoints = 0;
    for (const entry of treeList) {
      const tRec = asRecord(entry);
      if (!tRec) continue;
      const spent = pickNumber(tRec.spent_points);
      if (spent !== null) {
        pts.push(spent);
        if (spent > bestTreePoints) {
          bestTreePoints = spent;
          bestTreeName =
            pickString(tRec.specialization_name) ??
            pickString(tRec.specialization) ??
            pickString(tRec.name);
        }
      }
    }
    if (pts.length > 0 && pts.some((p) => p > 0)) {
      talentsLabel = pts.join('/');
      if (!detectedSpec && bestTreeName) {
        detectedSpec = bestTreeName;
      }
    }
  }

  return {
    spec: detectedSpec,
    talents: talentsLabel ?? detectedSpec,
  };
}

export function parseForeverEquipment(raw: unknown): {
  equipped_items: BlizzardEquipmentItem[];
  computed_ilvl: number | null;
  weapon: string | null;
  offhand: string | null;
  gear_summary: string | null;
} {
  const equipRec = asRecord(raw);
  const rawItems = Array.isArray(equipRec?.equipped_items) ? equipRec.equipped_items : [];
  const items: BlizzardEquipmentItem[] = [];
  let sum = 0;
  let count = 0;
  let weapon: string | null = null;
  let offhand: string | null = null;

  for (const item of rawItems) {
    const rec = asRecord(item);
    if (!rec) continue;
    const itemName = pickString(rec.name) ?? pickString(rec.item);
    if (!itemName) continue;
    const slotRec = asRecord(rec.slot);
    const slotType = typeof slotRec?.type === 'string' ? slotRec.type.trim().toUpperCase() : 'UNKNOWN';
    const slotName = pickString(rec.slot);
    const qualityRec = asRecord(rec.quality);
    const quality =
      typeof qualityRec?.type === 'string' ? qualityRec.type.trim().toUpperCase() : pickString(rec.quality);
    const lvl = pickNumber(rec.item_level) ?? pickNumber(rec.level);
    if (lvl !== null && lvl > 0) {
      sum += lvl;
      count += 1;
    }
    items.push({
      slot: slotType,
      slot_name: slotName,
      name: itemName,
      quality,
      item_level: lvl,
    });
    if (slotType === 'MAIN_HAND' && !weapon) {
      weapon = itemName;
    } else if ((slotType === 'OFF_HAND' || slotType === 'RANGED') && !offhand) {
      offhand = itemName;
    }
  }

  const computedIlvl = count > 0 ? Math.round(sum / count) : null;
  const summaryParts: string[] = [];
  if (items.length > 0) summaryParts.push(`${items.length} Slots`);
  if (weapon) summaryParts.push(weapon);
  else if (computedIlvl !== null) summaryParts.push(`Ø iLvl ${computedIlvl}`);

  return {
    equipped_items: items,
    computed_ilvl: computedIlvl,
    weapon,
    offhand,
    gear_summary: summaryParts.length > 0 ? summaryParts.join(' · ') : null,
  };
}

export function parseForeverCharacterPayload(params: {
  summary: unknown;
  statistics?: unknown;
  media?: unknown;
  equipment?: unknown;
  professions?: unknown;
  specializations?: unknown;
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

  const titleRec = asRecord(s.active_title);
  const titleName = pickString(s.active_title);
  const titleDisplay =
    typeof titleRec?.display_string === 'string' && titleRec.display_string.trim()
      ? titleRec.display_string.trim()
      : titleName
        ? `${fullName}, ${titleName}`
        : null;

  const equip = parseForeverEquipment(params.equipment);
  const prof = parseForeverProfessions(params.professions);
  const specs = parseForeverSpecializations(params.specializations);
  const media = parseForeverMedia(params.media);

  return {
    name,
    surname,
    full_name: fullName,
    level: pickNumber(s.level),
    race: pickString(s.race),
    class_name: className,
    class_id: classId,
    spec: pickString(s.active_spec) ?? specs.spec,
    talents: specs.talents,
    guild: pickString(s.guild),
    faction: pickString(s.faction),
    ruleset: pickString(s.ruleset),
    title: titleName,
    title_display: titleDisplay,
    equipped_ilvl: pickNumber(s.equipped_item_level) ?? equip.computed_ilvl,
    average_ilvl: pickNumber(s.average_item_level),
    achievement_points: pickNumber(s.achievement_points),
    honorable_kills: pickNumber(s.honorable_kills),
    professions: prof.professions,
    professions_summary: prof.summary,
    weapon: equip.weapon,
    offhand: equip.offhand,
    gear_summary: equip.gear_summary,
    equipped_items: equip.equipped_items,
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
      const [statsRes, mediaRes, equipRes, profRes, specRes] = await Promise.allSettled([
        this.fetchOptionalJson(`${base}/statistics?${qs}`, token),
        this.fetchOptionalJson(`${base}/character-media?${qs}`, token),
        this.fetchOptionalJson(`${base}/equipment?${qs}`, token),
        this.fetchOptionalJson(`${base}/professions?${qs}`, token),
        this.fetchOptionalJson(`${base}/specializations?${qs}`, token),
      ]);

      const character = parseForeverCharacterPayload({
        summary: summaryJson,
        statistics: statsRes.status === 'fulfilled' ? statsRes.value : null,
        media: mediaRes.status === 'fulfilled' ? mediaRes.value : null,
        equipment: equipRes.status === 'fulfilled' ? equipRes.value : null,
        professions: profRes.status === 'fulfilled' ? profRes.value : null,
        specializations: specRes.status === 'fulfilled' ? specRes.value : null,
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
