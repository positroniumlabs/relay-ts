import type {
  BroadcastTemplateSettings,
  StreamerConfig,
} from '../config/schema.js';

export interface BroadcastMetadataInput {
  streamer: Pick<
    StreamerConfig,
    'id' | 'name' | 'tiktok' | 'youtube_title_template' | 'youtube_description_note'
  >;
  tiktokTitle?: string;
  now?: Date;
  timestampLines?: readonly string[];
}

export interface RenderedBroadcastMetadata {
  title: string;
  description: string;
}

const YOUTUBE_TITLE_MAX = 100;
const YOUTUBE_DESCRIPTION_MAX = 5000;

export function buildTemplateVariables(
  input: BroadcastMetadataInput,
): Record<string, string> {
  const now = input.now ?? new Date();
  const handle = input.streamer.tiktok.replace(/^@/, '').trim();
  const handleClean = handle.replace(/[^a-zA-Z0-9_]/g, '');
  const dateStr = now.toLocaleDateString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/Berlin',
  });
  const timeStr = now.toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  });
  const weekday = now.toLocaleDateString('de-DE', {
    weekday: 'long',
    timeZone: 'Europe/Berlin',
  });

  return {
    streamer: input.streamer.name.trim() || handle || 'TikTok Live',
    name: input.streamer.name.trim() || handle || 'TikTok Live',
    handle: handle || 'tiktok',
    handle_clean: handleClean || 'tiktok',
    tiktok_url: handle ? `https://www.tiktok.com/@${handle}` : '',
    tiktok_title: (input.tiktokTitle ?? '').replace(/[\r\n]+/g, ' ').trim(),
    date: dateStr,
    time: timeStr,
    weekday,
    streamer_note: (input.streamer.youtube_description_note ?? '').trim(),
  };
}

function replaceVariables(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-z0-9_]+)\}/gi, (match, key: string) => {
    const lower = key.toLowerCase();
    return lower in vars ? (vars[lower] ?? '') : match;
  });
}

/**
 * Renders a multiline block and drops individual lines whose placeholders all
 * evaluated to empty (e.g. `TikTok-Titel: {tiktok_title}` when no title exists).
 */
function renderDescriptionBlock(content: string, vars: Record<string, string>): string {
  const lines = content.split(/\r?\n/);
  const renderedLines: string[] = [];

  for (const line of lines) {
    const tokens = [...line.matchAll(/\{([a-z0-9_]+)\}/gi)].map((m) => (m[1] ?? '').toLowerCase());
    if (tokens.length > 0 && tokens.every((token) => token in vars && !vars[token])) {
      continue;
    }
    const rendered = replaceVariables(line, vars).trimEnd();
    if (rendered.trim() || line.trim() === '') {
      renderedLines.push(rendered);
    }
  }

  return renderedLines.join('\n').trim();
}

function clampTitle(raw: string, fallback: string): string {
  const normalized = raw.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const text = normalized || fallback;
  return text.length <= YOUTUBE_TITLE_MAX
    ? text
    : `${text.slice(0, YOUTUBE_TITLE_MAX - 1).trimEnd()}…`;
}

function clampDescription(raw: string): string {
  const text = raw.trim();
  return text.length <= YOUTUBE_DESCRIPTION_MAX
    ? text
    : `${text.slice(0, YOUTUBE_DESCRIPTION_MAX - 1).trimEnd()}…`;
}

export function buildBroadcastMetadata(
  template: BroadcastTemplateSettings,
  input: BroadcastMetadataInput,
): RenderedBroadcastMetadata {
  const vars = buildTemplateVariables(input);
  const fallbackTitle = `${vars.streamer} – LIVE`;

  let titleRaw: string;
  const override = input.streamer.youtube_title_template?.trim();
  if (override) {
    titleRaw = replaceVariables(override, vars);
  } else {
    const sep = template.title_separator || ' · ';
    const parts = template.title_modules
      .filter((mod) => mod.enabled)
      .map((mod) => replaceVariables(mod.value, vars).replace(/[\r\n]+/g, ' ').trim())
      .filter(Boolean);
    titleRaw = parts.join(sep);
  }

  const descriptionParts: string[] = [];
  let timestampIndex = -1;
  for (const mod of template.description_modules) {
    if (!mod.enabled) continue;
    if (mod.kind === 'timestamps') {
      if (timestampIndex < 0) timestampIndex = descriptionParts.length;
      continue;
    }
    const block = renderDescriptionBlock(mod.content, vars);
    if (block) descriptionParts.push(block);
  }
  if (timestampIndex >= 0 && input.timestampLines?.length) {
    insertTimestamps(descriptionParts, timestampIndex, input.timestampLines);
  }

  return {
    title: clampTitle(titleRaw, fallbackTitle),
    description: clampDescription(descriptionParts.join('\n\n')),
  };
}

function insertTimestamps(parts: string[], index: number, lines: readonly string[]): void {
  let block = 'Zeitstempel';
  const space = YOUTUBE_DESCRIPTION_MAX - parts.join('\n\n').length - (parts.length ? 2 : 0);
  for (const line of lines) {
    if (block.length + 1 + line.length > space) break;
    block += '\n' + line;
  }
  if (block.includes('\n')) parts.splice(index, 0, block);
}

/** Preserve the current Studio text when publishing only the generated block. */
export function patchTimestamps(
  description: string,
  template: BroadcastTemplateSettings,
  lines: readonly string[],
): string {
  const enabled = template.description_modules.filter((mod) => mod.enabled);
  const position = enabled.findIndex((mod) => mod.kind === 'timestamps');
  if (position < 0 || !lines.length) return description;
  const parts = description ? description.split('\n\n') : [];
  const previous = parts.findIndex((part) => /^Zeitstempel(?:\n(?:\d+:)?\d\d:\d\d [^\n]+)+$/u.test(part));
  if (previous >= 0) parts.splice(previous, 1);
  const index = previous >= 0 ? previous : position === enabled.length - 1 ? parts.length : position;
  insertTimestamps(parts, index, lines);
  return parts.join('\n\n');
}
