export const CHATBOT_BUILT_IN_COMMANDS = [
  { id: 'points', defaultName: 'points', legacyAliases: ['punkte'], label: 'Punktestand', group: 'points' },
  { id: 'top', defaultName: 'top', legacyAliases: ['leaderboard'], label: 'Rangliste', group: 'points' },
  { id: 'give', defaultName: 'give', legacyAliases: [], label: 'Punkte schenken', group: 'points' },
  { id: 'gamble', defaultName: 'gamble', legacyAliases: ['roulette'], label: 'Gamble / Würfeln', group: 'games' },
  { id: 'slots', defaultName: 'slots', legacyAliases: [], label: 'Slots', group: 'games' },
  { id: 'heist', defaultName: 'heist', legacyAliases: [], label: 'Heist', group: 'games' },
  { id: 'addpoints', defaultName: 'addpoints', legacyAliases: ['punktegeben'], label: 'Mod: Punkte geben', group: 'mod' },
  { id: 'setpoints', defaultName: 'setpoints', legacyAliases: [], label: 'Mod: Punkte setzen', group: 'mod' },
  { id: 'airdrop', defaultName: 'airdrop', legacyAliases: [], label: 'Mod: Airdrop', group: 'mod' },
  { id: 'schaetzenstart', defaultName: 'schätzenstart', legacyAliases: [], label: 'Mod: Schätzrunde starten', group: 'community' },
  { id: 'tipp', defaultName: 'tipp', legacyAliases: [], label: 'Schätz-Tipp', group: 'community' },
  { id: 'verlosungstart', defaultName: 'verlosungstart', legacyAliases: [], label: 'Mod: Verlosung starten', group: 'community' },
  { id: 'los', defaultName: 'los', legacyAliases: [], label: 'Verlosungs-Los', group: 'community' },
  { id: 'antwort', defaultName: 'antwort', legacyAliases: [], label: 'Quiz-Antwort', group: 'community' },
  { id: 'rundeabbruch', defaultName: 'rundeabbruch', legacyAliases: [], label: 'Mod: Runde abbrechen', group: 'community' },
  { id: 'duell', defaultName: 'duell', legacyAliases: [], label: 'Duell herausfordern', group: 'community' },
  { id: 'annehmen', defaultName: 'annehmen', legacyAliases: [], label: 'Duell annehmen', group: 'community' },
  { id: 'zielstart', defaultName: 'zielstart', legacyAliases: [], label: 'Mod: Ziel starten', group: 'community' },
  { id: 'zielabbruch', defaultName: 'zielabbruch', legacyAliases: [], label: 'Mod: Ziel abbrechen', group: 'community' },
  { id: 'spenden', defaultName: 'spenden', legacyAliases: [], label: 'Für Ziel spenden', group: 'community' },
  { id: 'ziel', defaultName: 'ziel', legacyAliases: [], label: 'Ziel-Stand', group: 'community' },
  { id: 'shop', defaultName: 'shop', legacyAliases: [], label: 'Shop anzeigen', group: 'community' },
  { id: 'einloesen', defaultName: 'einlösen', legacyAliases: ['einloesen'], label: 'Shop einlösen', group: 'community' },
  { id: 'streamer', defaultName: 'streamer', legacyAliases: [], label: 'Aktuelle Quelle', group: 'restream' },
  { id: 'uptime', defaultName: 'uptime', legacyAliases: [], label: 'Streamdauer', group: 'restream' },
  { id: 'zuschauer', defaultName: 'zuschauer', legacyAliases: [], label: 'TikTok-Zuschauer', group: 'restream' },
  { id: 'queue', defaultName: 'queue', legacyAliases: [], label: 'Regie-Queue', group: 'restream' },
  { id: 'next', defaultName: 'next', legacyAliases: [], label: 'Nächster Eintrag', group: 'restream' },
  { id: 'wette', defaultName: 'wette', legacyAliases: [], label: 'PK-Wette', group: 'restream' },
  { id: 'claim', defaultName: 'claim', legacyAliases: [], label: 'Coin-Regen', group: 'restream' },
  // Existing aliases take precedence over inactive minigame defaults.
  { id: 'raid', defaultName: 'raid', legacyAliases: [], label: 'Bosskampf', group: 'minigames' },
  { id: 'daily', defaultName: 'daily', legacyAliases: [], label: 'Tagesbonus', group: 'minigames' },
  { id: 'streak', defaultName: 'streak', legacyAliases: [], label: 'Serie', group: 'minigames' },
  { id: 'vote', defaultName: 'vote', legacyAliases: [], label: 'Abstimmung', group: 'minigames' },
  { id: 'wort', defaultName: 'wort', legacyAliases: [], label: 'Wort-Rätsel', group: 'minigames' },
  { id: 'sfx', defaultName: 'sfx', legacyAliases: [], label: 'Verfügbare Sounds', group: 'viewer' },
  { id: 'song', defaultName: 'song', legacyAliases: [], label: 'Aktueller Titel', group: 'viewer' },
  { id: 'wunsch', defaultName: 'wunsch', legacyAliases: [], label: 'Streamer-Wunsch', group: 'viewer' },
  { id: 'help', defaultName: 'help', legacyAliases: [], label: 'Befehlsübersicht', group: 'viewer' },
  { id: 'langwette', defaultName: 'langwette', legacyAliases: [], label: 'Langzeitwette setzen', group: 'longbets' },
  { id: 'langwetten', defaultName: 'langwetten', legacyAliases: [], label: 'Laufende Langzeitwetten', group: 'longbets' },
  { id: 'meinewetten', defaultName: 'meinewetten', legacyAliases: [], label: 'Eigene Tipps', group: 'longbets' },
  { id: 'wettadmin', defaultName: 'wettadmin', legacyAliases: [], label: 'Langzeitwetten verwalten', group: 'longbets' },
] as const;

export type ChatbotBuiltInCommandId = (typeof CHATBOT_BUILT_IN_COMMANDS)[number]['id'];

export type ChatbotCommandAliases = Partial<Record<ChatbotBuiltInCommandId, string>>;

export const CHATBOT_COMMAND_NAME_REGEX = /^[a-z0-9äöüß_-]{1,24}$/;

const COMMAND_DEF_MAP = new Map<ChatbotBuiltInCommandId, (typeof CHATBOT_BUILT_IN_COMMANDS)[number]>(
  CHATBOT_BUILT_IN_COMMANDS.map((def) => [def.id, def]),
);

/** Returns the active primary command name (without prefix) for a built-in command ID. */
export function getBuiltInCommandName(
  id: ChatbotBuiltInCommandId,
  aliases?: ChatbotCommandAliases,
): string {
  const custom = aliases?.[id]?.trim().toLowerCase();
  if (custom) return custom;
  return COMMAND_DEF_MAP.get(id)!.defaultName;
}

/**
 * Returns all active trigger names (primary + legacy aliases when not renamed)
 * for a given built-in command ID.
 */
export function getBuiltInCommandTriggers(
  id: ChatbotBuiltInCommandId,
  aliases?: ChatbotCommandAliases,
): string[] {
  const def = COMMAND_DEF_MAP.get(id)!;
  const custom = aliases?.[id]?.trim().toLowerCase();
  if (custom && custom !== def.defaultName) {
    return [custom];
  }
  const triggers = [def.defaultName, ...def.legacyAliases];
  return [...new Set(triggers)];
}

/** Builds a lookup map from incoming lowercase command name -> built-in command ID. */
export function buildBuiltInCommandLookup(
  aliases?: ChatbotCommandAliases,
): Map<string, ChatbotBuiltInCommandId> {
  const lookup = new Map<string, ChatbotBuiltInCommandId>();
  for (const def of CHATBOT_BUILT_IN_COMMANDS) {
    for (const trigger of getBuiltInCommandTriggers(def.id, aliases)) {
      if (!lookup.has(trigger)) {
        lookup.set(trigger, def.id);
      }
    }
  }
  return lookup;
}

/** Resolves an incoming command token (without prefix) to its built-in command ID, if any. */
export function resolveBuiltInCommand(
  rawCommand: string | undefined,
  aliases?: ChatbotCommandAliases,
): ChatbotBuiltInCommandId | undefined {
  const normalized = rawCommand?.trim().toLowerCase();
  if (!normalized) return undefined;
  for (const def of CHATBOT_BUILT_IN_COMMANDS) {
    const primary = getBuiltInCommandName(def.id, aliases);
    if (primary === normalized) return def.id;
    if (primary === def.defaultName && def.legacyAliases.some((name) => name === normalized)) return def.id;
  }
  return undefined;
}

/** One tokenization and alias resolution per incoming command, including custom ones. */
export function parseChatCommand(text: string, prefix: string, aliases?: ChatbotCommandAliases) {
  const trimmed = text.trim();
  if (!trimmed.startsWith(prefix)) return;
  const [raw, ...args] = trimmed.slice(prefix.length).trim().split(/\s+/);
  if (!raw) return;
  const token = raw.toLowerCase();
  const id = resolveBuiltInCommand(token, aliases);
  return { token, args, id, group: id && COMMAND_DEF_MAP.get(id)?.group };
}

export type ParsedChatCommand = NonNullable<ReturnType<typeof parseChatCommand>>;
