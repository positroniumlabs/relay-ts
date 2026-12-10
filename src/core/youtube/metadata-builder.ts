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

  const descriptionParts = template.description_modules
    .filter((mod) => mod.enabled)
    .map((mod) => renderDescriptionBlock(mod.content, vars))
    .filter(Boolean);

  return {
    title: clampTitle(titleRaw, fallbackTitle),
    description: clampDescription(descriptionParts.join('\n\n')),
  };
}
