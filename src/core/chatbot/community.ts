import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import { getBuiltInCommandName, parseChatCommand, type ParsedChatCommand } from '../../shared/chatbot-commands.js';
import { formatChatbotMessage } from '../../shared/chatbot-templates.js';
import { chatbotShopNameKey } from '../../shared/chatbot-shop.js';
import { SoundQueueFullError } from '../soundboard/types.js';
import type { ChatbotCommunitySettings } from '../config/schema.js';
import { parseBetAmount, type OutboundReply } from './games.js';
import { NIGHTBOT_MAX_MESSAGE_LENGTH } from './nightbot.js';
import type { ChatbotPointsStore } from './points-store.js';
import {
  formatMention,
  YOUTUBE_CHAT_MAX_LENGTH,
  isAdminCommandAllowed,
  type ChatbotConfig,
  type ChatbotToastInput,
  type YouTubeInnerTubeMessage,
} from './types.js';

type Reward = NonNullable<ChatbotCommunitySettings['goal_reward']>;
export type CommunityRewardRunner = (
  reward: Reward,
  signal?: AbortSignal,
  onSoundAccepted?: (ahead: number) => void,
) => Promise<void>;
type Viewer = Pick<YouTubeInnerTubeMessage, 'channelId' | 'displayName'>;
type RoundEntry = { viewer: Viewer; value: number };
type Round = {
  kind: 'schätzen' | 'quiz' | 'verlosung';
  answer: number;
  prize: number;
  fastestBonus: number;
  prizeLabel: string;
  announcement: string;
  deadline: number;
  entries: Map<string, RoundEntry>;
  timer: ReturnType<typeof setTimeout>;
};
type Duel = { challenger: Viewer; target: Viewer; stake: number; expiresAt: number };
type Goal = { target: number; total: number; entries: Map<string, RoundEntry> };

interface CommunityOptions {
  store: ChatbotPointsStore;
  getConfig: () => ChatbotConfig;
  getSettings: () => ChatbotCommunitySettings;
  publicShopUrl?: string;
  emitReply: (reply: OutboundReply) => void;
  updateOverlay?: (toast: ChatbotToastInput) => void;
  runReward?: CommunityRewardRunner;
  now: () => number;
  random?: () => number;
}

const REDEEM_THROTTLE_SECONDS = 2;
const ENTRY_LIMIT = 5000;
const PRIZE_LIMIT = 1_000_000;

function integer(raw: string | undefined, min: number, max: number): number | undefined {
  if (!raw || !/^-?\d+$/.test(raw)) return;
  const value = Number(raw);
  if (Number.isSafeInteger(value) && value >= min && value <= max) return value;
}

function viewerOf(message: Viewer): Viewer {
  return { channelId: message.channelId, displayName: message.displayName };
}

export class ChatbotCommunity {
  private round?: Round;
  private goal?: Goal;
  private readonly duels = new Map<string, Duel>();
  private readonly overlayState = new Map<string, string>();
  private readonly cooldowns = new Map<string, number>();
  private nextCooldownCleanup = 0;
  private readonly purchases = new Set<Promise<void>>();
  private soundRewards = new AbortController();
  private timers: ReturnType<typeof setInterval>[] = [];
  private live = false;

  constructor(private readonly options: CommunityOptions) {}

  updateTimers(live: boolean, refresh = false): void {
    if (this.live === live && !refresh) return;
    this.live = live;
    this.scheduleTimers();
  }

  private scheduleTimers(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    if (!this.live) return;
    this.timers = this.options.getSettings().timers.map((timer) => setInterval(() => {
      this.reply('timer', timer.text, undefined, timer.output);
    }, timer.interval_minutes * 60_000).unref());
  }

  async stop(): Promise<void> {
    this.updateTimers(false);
    this.cancelRound();
    this.goal = undefined;
    this.updateOverlay();
    this.duels.clear();
    this.cooldowns.clear();
    this.soundRewards.abort();
    await Promise.allSettled(this.purchases);
    this.soundRewards = new AbortController();
  }

  handleMessage(message: YouTubeInnerTubeMessage, parsed?: ParsedChatCommand): boolean {
    const config = this.options.getConfig();
    const input = parsed ?? parseChatCommand(message.text, config.commandPrefix, config.commandAliases);
    if (!input) return false;
    const { token: command, id: resolved, args } = input;
    const admin = isAdminCommandAllowed(config, message);
    switch (resolved) {
      case 'schaetzenstart':
      case 'verlosungstart':
        if (!admin) return false;
        this.startRound(resolved, args);
        return true;
      case 'rundeabbruch':
        if (!admin) return false;
        if (this.round) {
          this.cancelRound();
          this.reply(
            command ?? resolved,
            formatChatbotMessage('runde_cancelled', config.commandTemplates),
          );
        }
        return true;
      case 'tipp':
      case 'antwort':
      case 'los':
        this.enterRound(resolved, args[0], message);
        return true;
      case 'duell':
        this.challenge(message, args);
        return true;
      case 'annehmen':
        this.accept(message);
        return true;
      case 'zielstart':
        if (!admin) return false;
        this.startGoal(args[0]);
        return true;
      case 'zielabbruch':
        if (!admin) return false;
        if (this.goal) {
          this.goal = undefined;
          this.updateOverlay();
          this.reply(
            command ?? resolved,
            formatChatbotMessage('ziel_cancelled', config.commandTemplates),
          );
        }
        return true;
      case 'spenden':
        this.pledge(message, args[0]);
        return true;
      case 'ziel':
        if (this.canReply('ziel')) this.reply(command ?? resolved, this.goalText());
        return true;
      case 'shop':
        this.listShop(args);
        return true;
      case 'einloesen':
        this.redeem(message, args.join(' '));
        return true;
      default:
        return this.customCommand(command, message);
    }
  }

  startQuiz(input: {
    seconds: number;
    prize: number;
    fastestBonus?: number;
    answer: 'A' | 'B' | 'C';
    question: string;
    choices: string[];
  }): void {
    const [a, b, c] = input.choices;
    const cfg = this.options.getConfig();
    const antwortCmd = getBuiltInCommandName('antwort', cfg.commandAliases);
    this.openRound('quizstart', input.seconds, {
      kind: 'quiz',
      answer: 'ABC'.indexOf(input.answer),
      prize: input.prize,
      fastestBonus: input.fastestBonus ?? 0,
      prizeLabel: '',
      announcement: formatChatbotMessage('quiz_open', cfg.commandTemplates, {
        question: input.question,
        a,
        b,
        c,
        command: `${cfg.commandPrefix}${antwortCmd}`,
      }),
    });
  }

  status() {
    return {
      round: this.round ? {
        kind: this.round.kind,
        ends_at_ms: this.round.deadline,
        participants: this.round.entries.size,
      } : null,
      goal: this.goal ? { target: this.goal.target, pledged: this.goal.total } : null,
    };
  }

  updateOverlay(): void {
    const { round, goal } = this;
    const show = this.options.getConfig().outputMode !== 'chat';
    this.publishOverlay({
      id: 'chatbot-goal',
      command: 'ziel',
      text: goal ? this.goalText() : '',
      durationMs: 0,
      triggeredBy: 'Chatbot',
      priority: 'game',
      live: { progress: goal ? goal.total / goal.target : undefined },
      dismiss: !show || !goal,
    });
    this.publishOverlay({
      id: 'chatbot-round',
      command: round?.kind ?? 'runde',
      text: round ? `${round.announcement} · ${round.entries.size} dabei · ${formatChatbotPoints(round.prize)} ${this.options.getConfig().currencyName}` : '',
      durationMs: 0,
      triggeredBy: 'Chatbot',
      priority: 'game',
      live: { deadlineMs: round?.deadline },
      dismiss: !show || !round,
    });
  }

  private publishOverlay(toast: ChatbotToastInput): void {
    if (toast.dismiss) {
      if (!this.overlayState.delete(toast.id)) return;
    } else {
      const key = JSON.stringify(toast);
      if (this.overlayState.get(toast.id) === key) return;
      this.overlayState.set(toast.id, key);
    }
    this.options.updateOverlay?.(toast);
  }

  private reply(
    command: string,
    text: string,
    viewer?: Viewer,
    output?: ChatbotCommunitySettings['commands'][number]['output'],
  ): void {
    this.options.emitReply({
      command,
      text,
      triggeredBy: viewer?.displayName ?? 'Chatbot',
      priority: 'game',
      outputMode: output === 'default' ? undefined : output,
    });
  }

  private canReply(key: string, seconds = 5): boolean {
    const now = this.options.now();
    if ((this.cooldowns.get(key) ?? -Infinity) > now) return false;
    this.cooldowns.set(key, now + seconds * 1000);
    return true;
  }

  private startRound(command: 'schaetzenstart' | 'verlosungstart', args: string[]): void {
    const cfg = this.options.getConfig();
    const prefix = cfg.commandPrefix;
    const cmdLabel = getBuiltInCommandName(command, cfg.commandAliases);
    const duration = integer(args[0], 5, 300);
    const prize = integer(args[1], 0, PRIZE_LIMIT);
    const guessing = command === 'schaetzenstart';
    const min = guessing ? integer(args[2], -PRIZE_LIMIT, PRIZE_LIMIT) : 0;
    const max = guessing ? integer(args[3], -PRIZE_LIMIT, PRIZE_LIMIT) : 1;
    if (
      duration === undefined || prize === undefined || min === undefined || max === undefined ||
      max <= min || (guessing && args.length !== 4)
    ) {
      const usage = guessing ? ' <Minimum> <Maximum>' : ' [Preis]';
      this.reply(cmdLabel, `Nutzung: ${prefix}${cmdLabel} <Sekunden 5–300> <Punkte>${usage}`);
      return;
    }
    const prizeLabel = guessing ? '' : args.slice(2).join(' ').slice(0, 60);
    const tippCmd = getBuiltInCommandName('tipp', cfg.commandAliases);
    const losCmd = getBuiltInCommandName('los', cfg.commandAliases);
    this.openRound(cmdLabel, duration, {
      kind: guessing ? 'schätzen' : 'verlosung',
      answer: guessing ? min + Math.floor(this.random() * (max - min + 1)) : 0,
      prize,
      fastestBonus: 0,
      prizeLabel,
      announcement: guessing
        ? formatChatbotMessage('schaetzen_open', cfg.commandTemplates, {
            min,
            max,
            command: `${prefix}${tippCmd}`,
          })
        : formatChatbotMessage('verlosung_open', cfg.commandTemplates, {
            prize_note: prizeLabel ? ` · ${prizeLabel}` : '',
            command: `${prefix}${losCmd}`,
          }),
    });
  }

  private openRound(
    command: string,
    duration: number,
    round: Omit<Round, 'deadline' | 'entries' | 'timer'>,
  ): void {
    if (this.round) {
      this.reply(command, 'Es läuft bereits eine Runde.');
      return;
    }
    this.round = {
      ...round,
      deadline: this.options.now() + duration * 1000,
      entries: new Map(),
      timer: setTimeout(() => this.finishRound(), duration * 1000).unref(),
    };
    this.updateOverlay();
    if (this.options.getConfig().outputMode !== 'overlay') {
      this.reply(command, `${round.announcement} (${duration} s)`, undefined, 'chat');
    }
  }

  private enterRound(command: 'tipp' | 'antwort' | 'los', rawValue: string | undefined, message: Viewer): void {
    const round = this.round;
    if (!round || round.deadline <= this.options.now() || round.entries.size >= ENTRY_LIMIT) return;
    const expected = round.kind === 'schätzen' ? 'tipp' : round.kind === 'quiz' ? 'antwort' : 'los';
    if (command !== expected || round.entries.has(message.channelId)) return;
    const value = command === 'tipp' ? integer(rawValue, -PRIZE_LIMIT, PRIZE_LIMIT)
      : command === 'antwort' ? ['a', 'b', 'c'].indexOf(rawValue?.toLowerCase() ?? '') : 0;
    if (value === undefined || (command === 'antwort' && value < 0)) return;
    round.entries.set(message.channelId, { viewer: viewerOf(message), value });
    this.updateOverlay();
  }

  private cancelRound(): void {
    if (this.round) clearTimeout(this.round.timer);
    this.round = undefined;
    this.updateOverlay();
  }

  private finishRound(): void {
    const round = this.round;
    if (!round) return;
    this.cancelRound();
    const entries = [...round.entries.values()];
    let winners: RoundEntry[];
    let result: string;
    if (round.kind === 'schätzen') {
      winners = entries.sort((a, b) => Math.abs(a.value - round.answer) - Math.abs(b.value - round.answer)).slice(0, 3);
      result = `Gesucht war ${round.answer}.`;
    } else if (round.kind === 'quiz') {
      winners = entries.filter((entry) => entry.value === round.answer);
      result = `Richtig war ${'ABC'[round.answer]}.`;
    } else {
      const winner = entries[Math.floor(this.random() * entries.length)];
      winners = winner ? [winner] : [];
      result = round.prizeLabel && winner
        ? `${winner.viewer.displayName} gewinnt „${round.prizeLabel}“.`
        : 'Verlosung beendet.';
    }
    for (const { viewer } of winners) this.credit(viewer, round.prize, round.kind);
    const fastest = round.kind === 'quiz' && round.fastestBonus > 0 ? winners[0]?.viewer : undefined;
    if (fastest) this.credit(fastest, round.fastestBonus, 'quiz_bonus');
    const names = winners.slice(0, 3).map(({ viewer }) => viewer.displayName).join(', ');
    const remaining = winners.length - 3;
    const currency = this.options.getConfig().currencyName;
    const bonus = fastest ? ` Bonus für ${fastest.displayName}: +${round.fastestBonus}.` : '';
    const payout = names && round.prize > 0
      ? ` ${names}${remaining > 0 ? ` +${remaining}` : ''} erhalten je ${formatChatbotPoints(round.prize)} ${currency}.`
      : names && !round.prizeLabel ? ` Gewinner: ${names}${remaining > 0 ? ` +${remaining}` : ''}.` : '';
    const outcome = names ? `${result}${bonus}${payout}` : `${result} Keine Gewinner.`;
    this.reply(round.kind, outcome);
  }

  private challenge(message: Viewer, args: string[]): void {
    if (!this.canReply('duel')) return;
    const { store, now, getConfig } = this.options;
    for (const [id, duel] of this.duels) {
      if (duel.expiresAt <= now()) this.duels.delete(id);
    }
    const target = store.findByIdentifier(args.slice(0, -1).join(' '));
    if (!target || target.channel_id === message.channelId) {
      this.reply('duell', 'Wähle einen anderen Zuschauer per eindeutigem Namen oder Kanal-ID.', message);
      return;
    }
    if (this.duels.has(target.channel_id) || this.duels.size >= 100) return;
    const bet = parseBetAmount(args.at(-1), store.getPoints(message.channelId), 1, PRIZE_LIMIT, getConfig().currencyName);
    if (!bet.ok || store.getPoints(target.channel_id) < bet.amount) {
      this.reply('duell', bet.ok ? 'Der andere Zuschauer hat zu wenig Punkte.' : bet.reason, message);
      return;
    }
    this.duels.set(target.channel_id, {
      challenger: viewerOf(message),
      target: { channelId: target.channel_id, displayName: target.display_name },
      stake: bet.amount,
      expiresAt: now() + 60_000,
    });
    const cfg = getConfig();
    const acceptCmd = getBuiltInCommandName('annehmen', cfg.commandAliases);
    this.reply(
      'duell',
      formatChatbotMessage('duell_challenge', cfg.commandTemplates, {
        target: formatMention(target.display_name),
        user: formatMention(message.displayName),
        amount: bet.amount,
        currency: cfg.currencyName,
        command: `${cfg.commandPrefix}${acceptCmd}`,
      }),
    );
  }

  private accept(message: Viewer): void {
    const duel = this.duels.get(message.channelId);
    if (!duel) return;
    this.duels.delete(message.channelId);
    if (duel.expiresAt <= this.options.now()) return;
    const { store, now, getConfig } = this.options;
    if ([duel.challenger, duel.target].some(({ channelId }) => store.getPoints(channelId) < duel.stake)) {
      this.reply('duell', 'Duell abgesagt. Der Punktestand reicht nicht mehr aus.');
      return;
    }
    const [winner, loser] = this.random() < 0.5
      ? [duel.challenger, message] : [message, duel.challenger];
    store.recordGameResult(loser.channelId, loser.displayName, duel.stake, -duel.stake, now(), 'duell');
    store.recordGameResult(winner.channelId, winner.displayName, duel.stake, duel.stake, now(), 'duell');
    const cfg = getConfig();
    this.reply(
      'duell',
      formatChatbotMessage('duell_win', cfg.commandTemplates, {
        winner: winner.displayName,
        loser: loser.displayName,
        amount: duel.stake,
        currency: cfg.currencyName,
      }),
    );
  }

  private startGoal(rawTarget: string | undefined): void {
    const target = integer(rawTarget, 1, PRIZE_LIMIT);
    const cfg = this.options.getConfig();
    if (this.goal || !target) {
      const startCmd = getBuiltInCommandName('zielstart', cfg.commandAliases);
      this.reply('ziel', this.goal ? this.goalText() : `Nutzung: ${cfg.commandPrefix}${startCmd} <Zielbetrag>`);
      return;
    }
    this.goal = { target, total: 0, entries: new Map() };
    this.updateOverlay();
    const spendenCmd = getBuiltInCommandName('spenden', cfg.commandAliases);
    this.reply(
      'ziel',
      formatChatbotMessage('ziel_open', cfg.commandTemplates, {
        status: this.goalText(),
        command: `${cfg.commandPrefix}${spendenCmd}`,
        total: 0,
        target,
        currency: cfg.currencyName,
      }),
    );
  }

  private goalText(): string {
    const cfg = this.options.getConfig();
    return this.goal
      ? formatChatbotMessage('ziel_status', cfg.commandTemplates, {
          total: this.goal.total,
          target: this.goal.target,
          currency: cfg.currencyName,
        })
      : formatChatbotMessage('ziel_empty', cfg.commandTemplates);
  }

  private pledge(message: Viewer, rawAmount: string | undefined): void {
    const goal = this.goal;
    const amount = integer(rawAmount, 1, PRIZE_LIMIT);
    if (!goal || !amount) return;
    const available = this.options.store.getPoints(message.channelId);
    const previous = goal.entries.get(message.channelId)?.value ?? 0;
    if (previous + amount > available || (!previous && goal.entries.size >= ENTRY_LIMIT)) return;
    const pledged = Math.min(amount, goal.target - goal.total);
    goal.entries.set(message.channelId, { viewer: viewerOf(message), value: previous + pledged });
    goal.total += pledged;
    if (goal.total < goal.target) {
      this.updateOverlay();
      return;
    }
    for (const [id, entry] of goal.entries) {
      if (this.options.store.getPoints(id) >= entry.value) continue;
      goal.total -= entry.value;
      goal.entries.delete(id);
    }
    if (goal.total < goal.target) {
      this.updateOverlay();
      this.reply('ziel', `${this.goalText()} Zusagen ohne ausreichende Punkte sind entfallen.`);
      return;
    }
    this.goal = undefined;
    this.updateOverlay();
    const entries = [...goal.entries.values()];
    const reward = this.options.getSettings().goal_reward;
    if (!reward) {
      for (const { viewer, value } of entries) this.credit(viewer, -value, 'ziel');
      this.reply('ziel', formatChatbotMessage('ziel_reached', this.options.getConfig().commandTemplates));
      return;
    }
    const booking = this.options.store.reserveReward(
      entries.map(({ viewer, value }) => ({ ...viewer, amount: value })),
      'ziel',
      this.options.now(),
    );
    this.trackReward(reward, booking, () => {
      this.reply('ziel', formatChatbotMessage('ziel_reward', this.options.getConfig().commandTemplates));
    }, () => {
      this.reply('ziel', 'Belohnung fehlgeschlagen. Die Punkte wurden erstattet.');
    });
  }

  private listShop(args: string[]): void {
    if (!this.canReply('shop')) return;
    const { shop } = this.options.getSettings();
    const [first, ...rest] = args;
    const hasPage = /^\d+$/.test(first ?? '');
    const query = chatbotShopNameKey((hasPage ? rest : args).join(' '));
    const cfg = this.options.getConfig();
    if (!shop.length) {
      this.reply('shop', formatChatbotMessage('shop_empty', cfg.commandTemplates));
      return;
    }

    const entries = shop
      .filter((item) => chatbotShopNameKey(item.name).includes(query) || item.alias.includes(query))
      .map((item) => `${item.name}${item.alias ? ` [${item.alias}]` : ''} (${formatChatbotPoints(item.price)})`);
    if (!entries.length) {
      this.reply('shop', 'Keine passenden Artikel gefunden.');
      return;
    }

    const shopCommand = cfg.commandPrefix + getBuiltInCommandName('shop', cfg.commandAliases);
    const redeemCommand = cfg.commandPrefix + getBuiltInCommandName('einloesen', cfg.commandAliases);
    const limit = cfg.chatProvider === 'nightbot' ? NIGHTBOT_MAX_MESSAGE_LENGTH : YOUTUBE_CHAT_MAX_LENGTH;
    const url = this.options.publicShopUrl ?? '';
    const link = url && Array.from(url).length <= limit ? ` · ${url}` : '';
    const render = (items: string, page: number, total: number, templates = cfg.commandTemplates) =>
      formatChatbotMessage('shop_list', templates, {
        entries: items,
        more: total > 1
          ? ` (${page}/${total}) · ${shopCommand} ${page % total + 1}${query ? ' <Suche>' : ''}`
          : '',
        redeem_command: redeemCommand,
      }) + link;

    // Reserve room for the largest possible page numbers before packing entries.
    const maxPages = entries.length;
    const fits = (value: string) => Array.from(value).length <= limit;
    const templates = entries.every((entry) => fits(render(entry, maxPages - 1, maxPages)))
      ? cfg.commandTemplates
      : {};
    if (link && !entries.every((entry) => fits(render(entry, maxPages - 1, maxPages, templates)))) {
      this.reply('shop', url);
      return;
    }
    const pages: string[] = [];
    let line = '';
    for (const entry of entries) {
      const combined = line ? `${line}, ${entry}` : entry;
      if (line && !fits(render(combined, maxPages - 1, maxPages, templates))) {
        pages.push(line);
        line = entry;
      } else {
        line = combined;
      }
    }
    pages.push(line);
    const page = integer(hasPage ? first : undefined, 1, pages.length);
    if (hasPage && page === undefined) {
      this.reply('shop', `Verfügbare Seiten: 1–${pages.length}.`);
      return;
    }
    const selected = page ?? 1;
    this.reply('shop', render(pages[selected - 1]!, selected, pages.length, templates));
  }

  private redeem(message: Viewer, name: string): void {
    // A single poll can contain requests from many different viewers.
    const now = this.options.now();
    const throttle = `redeem:${message.channelId}`;
    if (!this.canReply(throttle, REDEEM_THROTTLE_SECONDS)) return;
    if (now >= this.nextCooldownCleanup) {
      this.nextCooldownCleanup = now + REDEEM_THROTTLE_SECONDS * 1000;
      for (const [key, until] of this.cooldowns) if (until <= now) this.cooldowns.delete(key);
    }
    const key = chatbotShopNameKey(name);
    const item = key && this.options.getSettings().shop.find(
      (entry) => entry.alias === key || chatbotShopNameKey(entry.name) === key,
    );
    if (!item) {
      const cfg = this.options.getConfig();
      const shopCmd = getBuiltInCommandName('shop', cfg.commandAliases);
      this.reply('shop', `Artikel nicht gefunden. Übersicht: ${cfg.commandPrefix}${shopCmd}`, message);
      return;
    }
    const user = formatMention(message.displayName);
    const cooldownKey = `shop:${chatbotShopNameKey(item.name)}`;
    const remaining = (this.cooldowns.get(cooldownKey) ?? 0) - now;
    if (remaining > 0) {
      this.reply('shop', `${user} · „${item.name}“ ist in ${Math.ceil(remaining / 1000)} s wieder verfügbar.`, message);
      return;
    }
    const cfg = this.options.getConfig();
    if (this.options.store.getPoints(message.channelId) < item.price) {
      this.reply('shop', `${user} · Zu wenig ${cfg.currencyName}.`, message);
      return;
    }
    const until = now + item.cooldown_seconds * 1000;
    this.cooldowns.set(cooldownKey, until);
    const booking = this.options.store.reserveReward(
      [{ ...viewerOf(message), amount: item.price }], 'shop', now,
    );
    let acknowledged = false;
    let refunded = false;
    const acknowledge = (ahead = 0) => {
      if (acknowledged || refunded) return;
      acknowledged = true;
      const receipt = formatChatbotMessage('shop_redeem', cfg.commandTemplates, {
        user, item: item.name, price: item.price, currency: cfg.currencyName,
      });
      this.options.emitReply({
        command: 'shop_redeem',
        triggeredBy: message.displayName,
        priority: 'reward',
        text: ahead ? `${receipt} · Warteschlange: Platz ${ahead + 1}` : receipt,
        isCurrent: () => !refunded,
      });
    };
    this.trackReward(item, booking, acknowledge, (error) => {
      refunded = true;
      // A late failure must not clear a newer redemption's cooldown.
      if (this.cooldowns.get(cooldownKey) === until) this.cooldowns.delete(cooldownKey);
      const reason = error instanceof SoundQueueFullError ? error.message : `„${item.name}“ fehlgeschlagen.`;
      this.options.emitReply({
        command: 'shop_redeem',
        triggeredBy: message.displayName,
        priority: 'reward',
        text: `${user} · ${reason} Punkte wurden erstattet.`,
      });
    }, acknowledge);
  }

  private trackReward(
    reward: Reward,
    booking: number,
    onSuccess: () => void,
    onFailure: (error: unknown) => void,
    onSoundAccepted?: (ahead: number) => void,
  ): void {
    const play = async () => {
      if (!this.options.runReward) throw new Error('Chatbot rewards unavailable');
      if (reward.kind === 'sound') {
        await this.options.runReward(reward, this.soundRewards.signal, onSoundAccepted);
      } else {
        await this.options.runReward(reward);
      }
    };
    const pending = play().then(() => {
      this.options.store.settleReward(booking, true, this.options.now());
      onSuccess();
    }, (error: unknown) => {
      this.options.store.settleReward(booking, false, this.options.now());
      onFailure(error);
    });
    this.purchases.add(pending);
    void pending.then(() => this.purchases.delete(pending), () => this.purchases.delete(pending));
  }

  private customCommand(command: string | undefined, message: Viewer): boolean {
    const custom = this.options.getSettings().commands.find(({ name }) => name === command);
    if (!custom) return false;
    if (this.canReply(`command:${custom.name}`)) {
      this.reply(custom.name, custom.text, message, custom.output);
    }
    return true;
  }

  private credit(viewer: Viewer, amount: number, reason: string): void {
    this.options.store.adjustPoints(viewer.channelId, viewer.displayName, amount, this.options.now(), reason);
  }

  private random(): number {
    return this.options.random ? this.options.random() : Math.random();
  }
}
