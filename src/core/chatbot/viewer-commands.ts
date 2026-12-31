import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import {
  CHATBOT_BUILT_IN_COMMANDS,
  getBuiltInCommandName,
  resolveBuiltInCommand,
  type ChatbotBuiltInCommandId,
} from '../../shared/chatbot-commands.js';
import { formatChatbotMessage } from '../../shared/chatbot-templates.js';
import type { ChatbotCommunity } from './community.js';
import type { OutboundReply } from './games.js';
import type { ChatbotPointsStore } from './points-store.js';
import type { ChatBotServiceOptions } from './service.js';
import { formatMention, YOUTUBE_CHAT_MAX_LENGTH, type YouTubeInnerTubeMessage } from './types.js';

function wishHandle(raw: string) {
  const handle = raw.replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{2,32}$/.test(handle) && !handle.endsWith('.') && !handle.includes('..')
    ? handle
    : undefined;
}

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

// Keep whole commands on one page, including room for the next-page instruction.
function page(
  entries: string[],
  raw: string | undefined,
  command: string,
  label: string,
  limit = Infinity,
) {
  const pages: string[] = [];
  const budget = Math.max(20, YOUTUBE_CHAT_MAX_LENGTH - label.length - command.length - 18);
  let line = '';
  let count = 0;
  for (const entry of entries) {
    if (line && (count >= limit || line.length + entry.length + 3 > budget)) {
      pages.push(line);
      line = '';
      count = 0;
    }
    line += (line ? ' · ' : '') + entry;
    count++;
  }
  pages.push(line);
  const number = Number(raw);
  const index = Number.isInteger(number) && number >= 1 && number <= pages.length ? number - 1 : 0;
  const more =
    pages.length > 1
      ? ` (${index + 1}/${pages.length}) → ${command} ${((index + 1) % pages.length) + 1}`
      : '';
  return label + pages[index] + more;
}

export class ViewerCommands {
  private readonly cooldown = new Map<string, number>();

  constructor(
    private options: ChatBotServiceOptions,
    private store: ChatbotPointsStore,
    private emit: (reply: OutboundReply) => void,
    private community: () => ReturnType<ChatbotCommunity['status']>,
    private now: () => number,
  ) {}

  reset() {
    this.cooldown.clear();
  }

  private command(id: ChatbotBuiltInCommandId) {
    const cfg = this.options.getSettings();
    return cfg.command_prefix + getBuiltInCommandName(id, cfg.command_aliases);
  }

  handleMessage(msg: YouTubeInnerTubeMessage) {
    const text = msg.text.trim();
    const cfg = this.options.getSettings();
    if (!text.startsWith(cfg.command_prefix)) return false;
    const [token, ...args] = text.slice(cfg.command_prefix.length).trim().split(/\s+/);
    const id = resolveBuiltInCommand(token, cfg.command_aliases);
    if (id !== 'sfx' && id !== 'song' && id !== 'help' && id !== 'wunsch') return false;
    if (!cfg.viewer[id]) return false;
    const handle = id === 'wunsch' ? wishHandle(args.join(' ')) : undefined;
    // Allow a corrected handle or the next page without waiting for the user cooldown.
    const pageNumber = Number(args[0]);
    const variant =
      id === 'help' || id === 'sfx'
        ? Number.isInteger(pageNumber) && pageNumber >= 1 && pageNumber <= 30
          ? pageNumber
          : 1
        : id === 'wunsch' && !handle
          ? 'usage'
          : '';
    const key = id + ':' + msg.channelId + ':' + variant;
    if ((this.cooldown.get(key) ?? 0) > this.now()) return true;
    try {
      let reply: string;
      switch (id) {
        case 'help':
          reply = this.help(args[0]);
          break;
        case 'sfx':
          reply = this.sfx(args[0]);
          break;
        case 'song':
          reply = this.song();
          break;
        case 'wunsch':
          reply = this.wish(msg, handle);
          break;
      }
      this.cooldown.set(key, this.now() + cfg.user_cooldown_seconds * 1000);
      if (this.cooldown.size > 5000) this.cooldown.delete(this.cooldown.keys().next().value!);
      this.emit({
        command: id,
        text: reply,
        triggeredBy: msg.displayName,
        priority: id === 'wunsch' ? 'game' : 'info',
      });
    } catch (err) {
      this.options.logger.warn({ err, command: id }, 'Chatbot viewer command failed');
    }
    return true;
  }

  private song() {
    const cfg = this.options.getSettings();
    const board = this.options.soundboard?.();
    const track = board?.music;
    if (!board?.enabled || !board.attached || !track)
      return formatChatbotMessage('song_empty', cfg.command_templates);
    const time = cfg.viewer.song_time
      ? ` · ${clock(track.position)} / ${clock(track.duration)}`
      : '';
    return formatChatbotMessage(
      track.paused ? 'song_paused' : 'song_playing',
      cfg.command_templates,
      { title: track.name, time },
    );
  }

  private sfx(raw?: string) {
    const cfg = this.options.getSettings();
    const board = this.options.soundboard?.();
    if (!board?.enabled || !board.attached) return 'Das Soundboard ist gerade nicht aktiv.';
    const ids = new Set(board.sounds.map((sound) => sound.id));
    const entries = cfg.community.shop
      .filter((item) => item.kind === 'sound' && ids.has(item.target_id))
      .map((item) => `${item.name}${item.alias ? ' [' + item.alias + ']' : ''} (${formatChatbotPoints(item.price)})`);
    if (!entries.length) return formatChatbotMessage('sfx_empty', cfg.command_templates);
    const header = formatChatbotMessage('sfx_header', cfg.command_templates, {
      redeem_command: this.command('einloesen'),
    });
    return page(
      entries,
      raw,
      this.command('sfx'),
      header.endsWith(' ') ? header : `${header} `,
      cfg.viewer.sfx_page_size,
    );
  }

  private wish(msg: YouTubeInnerTubeMessage, handle?: string) {
    const cfg = this.options.getSettings();
    const cost = `${formatChatbotPoints(cfg.viewer.wish_price)} ${cfg.currency_name}`;
    const mention = formatMention(msg.displayName);
    if (!handle) {
      return `${mention} · Nutzung: ${this.command('wunsch')} @TikTokName (${cost})`;
    }
    const result = this.store.submitWish(
      msg.channelId,
      msg.displayName,
      handle,
      cfg.viewer.wish_price,
      this.now(),
    );
    if (result === 'submitted') {
      return formatChatbotMessage('wunsch_submitted', cfg.command_templates, {
        user: mention,
        handle,
        cost,
        price: cfg.viewer.wish_price,
        currency: cfg.currency_name,
      });
    }
    return (
      `${mention} · ` +
      {
        duplicate: 'Dieser Wunsch liegt der Regie schon vor.',
        pending: 'Du hast bereits einen offenen Wunsch.',
        full: 'Die Wunschliste ist voll.',
        insufficient: `Für einen Wunsch brauchst du ${cost}.`,
      }[result]
    );
  }

  private help(raw?: string) {
    const cfg = this.options.getSettings();
    const { round, goal } = this.community();
    const entries: string[] = [];
    for (const def of CHATBOT_BUILT_IN_COMMANDS) {
      const id = def.id;
      if (
        def.group === 'mod' ||
        ['schaetzenstart', 'verlosungstart', 'rundeabbruch', 'zielstart', 'zielabbruch'].includes(
          id,
        )
      )
        continue;
      if (def.group === 'games' && !cfg[def.id].enabled) continue;
      if (def.group === 'viewer' && !cfg.viewer[def.id]) continue;
      if (def.group === 'minigames' && !cfg.minigames[def.id]) continue;
      if (def.group === 'longbets' && (!cfg.longbets.enabled || id === 'wettadmin')) continue;
      if (def.group === 'restream' && !cfg.restream[def.id]) continue;
      if (def.group === 'silvester' && (!cfg.silvester.enabled || !cfg.silvester[def.id])) continue;
      if (
        (id === 'tipp' && round?.kind !== 'schätzen') ||
        (id === 'antwort' && round?.kind !== 'quiz') ||
        (id === 'los' && round?.kind !== 'verlosung') ||
        (id === 'spenden' && !goal) ||
        ((id === 'shop' || id === 'einloesen') && !cfg.community.shop.length)
      )
        continue;
      entries.push(this.command(id));
    }
    if (cfg.viewer.help_custom) {
      for (const item of cfg.community.commands) entries.push(cfg.command_prefix + item.name);
    }
    const helpPrefix = formatChatbotMessage('help_prefix', cfg.command_templates);
    return page(
      entries,
      raw,
      this.command('help'),
      helpPrefix.endsWith(' ') ? helpPrefix : `${helpPrefix} `,
    );
  }
}
