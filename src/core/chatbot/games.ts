import { getBuiltInCommandName, resolveBuiltInCommand } from '../../shared/chatbot-commands.js';
import { formatChatbotMessage } from '../../shared/chatbot-templates.js';
import { formatChatbotPoints, isYouTubeChannelId, MAX_CHATBOT_POINT_ADJUSTMENT } from '../../shared/chatbot-points.js';
import type { ChatbotPointsStore } from './points-store.js';
import {
  isAdminCommandAllowed,
  isChannelAllowed,
  isExcludedFromLeaderboard,
  formatMention,
  type ChatBotPriority,
  type ChatbotConfig,
  type ChatbotOutputMode,
  type YouTubeInnerTubeMessage,
} from './types.js';

const AIRDROP_ACTIVITY_WINDOW_MS = 10 * 60_000;

export interface OutboundReply {
  text: string;
  priority: ChatBotPriority;
  outputMode?: ChatbotOutputMode;
  /** A queued join confirmation is only useful during its recruiting round. */
  isCurrent?: () => boolean;
  command: string;
  triggeredBy: string;
}

export interface HeistParticipant {
  channelId: string;
  displayName: string;
  wager: number;
}

export type HeistPhase = 'idle' | 'recruiting' | 'cooldown';

export interface HeistSnapshot {
  phase: HeistPhase;
  participants: number;
  totalPool: number;
  endsAtMs: number | null;
}

export interface ParsedBetOk {
  ok: true;
  amount: number;
}

export interface ParsedBetError {
  ok: false;
  reason: string;
}

export type ParsedBetResult = ParsedBetOk | ParsedBetError;

/**
 * Parses a viewer wager argument (`100`, `all`, `half`, `50%`) and validates
 * against balance, minimum bet, and maximum bet.
 */
export function parseBetAmount(
  rawArg: string | undefined,
  balance: number,
  minBet: number,
  maxBet: number,
  currencyName: string,
): ParsedBetResult {
  if (!rawArg) {
    return { ok: false, reason: `Einsatz angeben (Min ${formatChatbotPoints(minBet)} ${currencyName}).` };
  }
  const normalized = rawArg.trim().toLowerCase();
  let amount: number;

  if (normalized === 'all' || normalized === 'alles' || normalized === 'max') {
    amount = Math.min(balance, maxBet);
  } else if (normalized === 'half' || normalized === 'halbe' || normalized === 'halb') {
    amount = Math.floor(Math.min(balance, maxBet * 2) / 2);
  } else if (/^\d{1,3}%$/.test(normalized)) {
    const pct = Number(normalized.slice(0, -1));
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return { ok: false, reason: 'Ungültiger Prozentwert (1–100%).' };
    }
    amount = Math.floor((balance * pct) / 100);
  } else if (/^\d+$/.test(normalized)) {
    amount = Number(normalized);
  } else {
    return { ok: false, reason: 'Ungültiger Einsatz (Zahl, all, half oder %).' };
  }

  amount = Math.trunc(amount);
  if (amount <= 0) {
    return { ok: false, reason: `Du hast nicht genug ${currencyName}.` };
  }
  if (amount < minBet) {
    return { ok: false, reason: `Mindesteinsatz: ${formatChatbotPoints(minBet)} ${currencyName}.` };
  }
  if (amount > maxBet) {
    return { ok: false, reason: `Maximaleinsatz: ${formatChatbotPoints(maxBet)} ${currencyName}.` };
  }
  if (amount > balance) {
    return { ok: false, reason: `Zu wenig ${currencyName} (Stand: ${formatChatbotPoints(balance)}).` };
  }
  return { ok: true, amount };
}

export interface ChatBotGameEngineOptions {
  store: ChatbotPointsStore;
  getConfig: () => ChatbotConfig;
  emitReply: (reply: OutboundReply) => void;
  /** Returns uniform float in [0, 1). Injectable for deterministic tests. */
  random?: () => number;
  now?: () => number;
}

interface ActiveHeist {
  startedAtMs: number;
  endsAtMs: number;
  participants: Map<string, HeistParticipant>;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Stateless command handler + stateful Heist coordinator for YouTube Live Chat.
 * Heist wagers are reserved in memory during recruiting and only settled on
 * resolution, so a restart/shutdown never eats viewer points.
 */
export class ChatBotGameEngine {
  private readonly rng: () => number;
  private readonly now: () => number;
  private readonly userCooldowns = new Map<string, number>();

  private readonly chatters = new Map<string, { displayName: string; seenAt: number }>();

  private activeHeist: ActiveHeist | null = null;
  private heistCooldownUntilMs = 0;

  constructor(private readonly options: ChatBotGameEngineOptions) {
    this.rng = options.random ?? Math.random;
    this.now = options.now ?? (() => Date.now());
  }

  getHeistSnapshot(): HeistSnapshot {
    const nowMs = this.now();
    if (this.activeHeist) {
      let totalPool = 0;
      for (const p of this.activeHeist.participants.values()) totalPool += p.wager;
      return {
        phase: 'recruiting',
        participants: this.activeHeist.participants.size,
        totalPool,
        endsAtMs: this.activeHeist.endsAtMs,
      };
    }
    if (nowMs < this.heistCooldownUntilMs) {
      return {
        phase: 'cooldown',
        participants: 0,
        totalPool: 0,
        endsAtMs: this.heistCooldownUntilMs,
      };
    }
    return { phase: 'idle', participants: 0, totalPool: 0, endsAtMs: null };
  }

  recordChatter(channelId: string, displayName: string): void {
    this.chatters.set(channelId, { displayName, seenAt: this.now() });
  }

  /** Clears stream activity and cancels any recruiting heist without charging participants. */
  shutdown(): void {
    this.chatters.clear();
    if (this.activeHeist?.timer) {
      clearTimeout(this.activeHeist.timer);
      this.activeHeist.timer = null;
    }
    this.activeHeist = null;
  }

  /** Manually resolves an active heist (useful for deterministic tests or admin trigger). */
  resolveHeistNow(): OutboundReply | null {
    return this.resolveHeist();
  }

  /**
   * Handles a normalized chat message if it starts with the configured command prefix.
   * Returns true if a command was recognized (even if rejected by cooldown/validation).
   */
  handleMessage(message: YouTubeInnerTubeMessage): boolean {
    const config = this.options.getConfig();
    const prefix = config.commandPrefix || '!';
    const trimmed = message.text.trim();
    if (!trimmed.startsWith(prefix)) return false;

    const parts = trimmed.slice(prefix.length).trim().split(/\s+/);
    const command = (parts[0] ?? '').toLowerCase();
    const args = parts.slice(1);
    if (!command) return false;

    const resolved = resolveBuiltInCommand(command, config.commandAliases);
    if (!resolved) return false;

    const isPrivileged = isAdminCommandAllowed(config, message);

    switch (resolved) {
      case 'points':
        return this.handlePoints(message, config);
      case 'top':
        return this.handleTop(message, config);
      case 'give':
        return this.handleGive(message, args, config);
      case 'gamble':
        return this.handleGamble(message, args[0], config);
      case 'slots':
        return this.handleSlots(message, args[0], config);
      case 'heist':
        return this.handleHeist(message, args[0], config);
      case 'addpoints':
        if (!isPrivileged) return false;
        return this.handleModAdjust(message, args, 'add', config);
      case 'airdrop':
        if (!isPrivileged) return true;
        return this.handleAirdrop(message, args, config);
      case 'setpoints':
        if (!isPrivileged) return false;
        return this.handleModAdjust(message, args, 'set', config);
      default:
        return false;
    }
  }

  private checkUserCooldown(channelId: string, config: ChatbotConfig): boolean {
    const cooldownMs = Math.max(0, config.userCooldownSeconds) * 1000;
    if (cooldownMs === 0) return true;
    const nowMs = this.now();
    const last = this.userCooldowns.get(channelId) ?? 0;
    if (nowMs - last < cooldownMs) return false;
    this.userCooldowns.set(channelId, nowMs);
    return true;
  }

  private reply(
    text: string,
    priority: ChatBotPriority,
    command: string,
    triggeredBy: string,
  ): void {
    this.options.emitReply({ text, priority, command, triggeredBy });
  }

  private handlePoints(message: YouTubeInnerTubeMessage, config: ChatbotConfig): boolean {
    if (!this.checkUserCooldown(message.channelId, config)) return true;
    const balance = this.options.store.getPoints(message.channelId);
    this.reply(
      formatChatbotMessage('points', config.commandTemplates, {
        user: formatMention(message.displayName),
        points: balance,
        currency: config.currencyName,
      }),
      'info',
      'points',
      message.displayName,
    );
    return true;
  }

  private handleTop(message: YouTubeInnerTubeMessage, config: ChatbotConfig): boolean {
    if (!this.checkUserCooldown(message.channelId, config)) return true;
    const top = this.options.store.leaderboard(5, '', (user) => isExcludedFromLeaderboard(config, user));
    if (top.length === 0) {
      this.reply(
        formatChatbotMessage('top_empty', config.commandTemplates, { currency: config.currencyName }),
        'info',
        'top',
        message.displayName,
      );
      return true;
    }
    const list = top.map((u, idx) => `${idx + 1}. ${u.display_name}: ${formatChatbotPoints(u.points)}`).join(' | ');
    this.reply(
      formatChatbotMessage('top', config.commandTemplates, {
        currency: config.currencyName,
        list,
      }),
      'info',
      'top',
      message.displayName,
    );
    return true;
  }

  private handleGive(
    message: YouTubeInnerTubeMessage,
    args: string[],
    config: ChatbotConfig,
  ): boolean {
    if (!this.checkUserCooldown(message.channelId, config)) return true;

    const targetIdentifier = args.slice(0, -1).join(' ').trim();
    const rawAmount = args.at(-1) ?? '';
    const amount = Number(rawAmount);
    if (
      args.length < 2 ||
      !targetIdentifier ||
      !/^\d+$/.test(rawAmount) ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > MAX_CHATBOT_POINT_ADJUSTMENT
    ) {
      this.reply(
        `${formatMention(message.displayName)} Nutzung: ${config.commandPrefix}${getBuiltInCommandName('give', config.commandAliases)} <Name> <Anzahl>`,
        'info',
        'give',
        message.displayName,
      );
      return true;
    }

    const lookup = this.options.store.lookupIdentifier(targetIdentifier);
    if (lookup.status === 'not_found') {
      this.reply(
        `${formatMention(message.displayName)} „${targetIdentifier}“ ist nicht in der Datenbank.`,
        'info',
        'give',
        message.displayName,
      );
      return true;
    }
    if (lookup.status === 'ambiguous') {
      this.reply(
        `${formatMention(message.displayName)} „${targetIdentifier}“ ist mehrdeutig. Bitte verwende die YouTube-Kanal-ID.`,
        'info',
        'give',
        message.displayName,
      );
      return true;
    }
    if (lookup.user.channel_id === message.channelId) {
      this.reply(
        `${formatMention(message.displayName)} Du kannst dir selbst keine ${config.currencyName} geben.`,
        'info',
        'give',
        message.displayName,
      );
      return true;
    }

    const transfer = this.options.store.transferPoints(
      message.channelId,
      message.displayName,
      lookup.user.channel_id,
      amount,
      this.now(),
    );
    if (!transfer.ok) {
      const reasonText =
        transfer.reason === 'insufficient_funds'
          ? `Zu wenig ${config.currencyName} (Stand: ${formatChatbotPoints(transfer.balance)}).`
          : transfer.reason === 'not_found'
            ? `„${targetIdentifier}“ ist nicht in der Datenbank.`
            : transfer.reason === 'self'
              ? `Du kannst dir selbst keine ${config.currencyName} geben.`
              : 'Ungültige Anzahl.';
      this.reply(`${formatMention(message.displayName)} ${reasonText}`, 'info', 'give', message.displayName);
      return true;
    }

    this.reply(
      formatChatbotMessage('give', config.commandTemplates, {
        from: formatMention(transfer.from.display_name),
        to: formatMention(transfer.to.display_name),
        amount,
        currency: config.currencyName,
        from_points: transfer.from.points,
        to_points: transfer.to.points,
      }),
      'info',
      'give',
      message.displayName,
    );
    return true;
  }

  private handleGamble(
    message: YouTubeInnerTubeMessage,
    rawBet: string | undefined,
    config: ChatbotConfig,
  ): boolean {
    if (!config.gamble.enabled) return true;
    if (!this.checkUserCooldown(message.channelId, config)) return true;

    const balance = this.options.store.getPoints(message.channelId);
    const parsed = parseBetAmount(
      rawBet,
      balance,
      config.gamble.minBet,
      config.gamble.maxBet,
      config.currencyName,
    );
    if (!parsed.ok) {
      this.reply(`${formatMention(message.displayName)} ${parsed.reason}`, 'game', 'gamble', message.displayName);
      return true;
    }

    const roll = Math.floor(this.rng() * 100) + 1;
    const jackpotThreshold = 101 - Math.min(100, Math.max(0, config.gamble.jackpotChancePercent));
    const winThreshold = 101 - Math.min(100, Math.max(0, config.gamble.winChancePercent));

    let netDelta: number;
    let templateId: 'gamble_jackpot' | 'gamble_win' | 'gamble_loss';
    if (config.gamble.jackpotChancePercent > 0 && roll >= jackpotThreshold) {
      netDelta = parsed.amount * 2;
      templateId = 'gamble_jackpot';
    } else if (config.gamble.winChancePercent > 0 && roll >= winThreshold) {
      netDelta = parsed.amount;
      templateId = 'gamble_win';
    } else {
      netDelta = -parsed.amount;
      templateId = 'gamble_loss';
    }

    const updated = this.options.store.recordGameResult(
      message.channelId,
      message.displayName,
      parsed.amount,
      netDelta,
      this.now(),
      'gamble',
    );
    this.reply(
      formatChatbotMessage(templateId, config.commandTemplates, {
        user: formatMention(message.displayName),
        roll,
        delta: Math.max(0, netDelta),
        amount: parsed.amount,
        currency: config.currencyName,
        points: updated.points,
      }),
      'game',
      'gamble',
      message.displayName,
    );
    return true;
  }

  private handleSlots(
    message: YouTubeInnerTubeMessage,
    rawBet: string | undefined,
    config: ChatbotConfig,
  ): boolean {
    if (!config.slots.enabled) return true;
    if (!this.checkUserCooldown(message.channelId, config)) return true;

    const balance = this.options.store.getPoints(message.channelId);
    const parsed = parseBetAmount(
      rawBet,
      balance,
      config.slots.minBet,
      config.slots.maxBet,
      config.currencyName,
    );
    if (!parsed.ok) {
      this.reply(`${formatMention(message.displayName)} ${parsed.reason}`, 'game', 'slots', message.displayName);
      return true;
    }

    const pool = config.slots.symbols.length > 0 ? config.slots.symbols : ['🍒', '🍋', '💎'];
    const r1 = pool[Math.floor(this.rng() * pool.length)]!;
    const r2 = pool[Math.floor(this.rng() * pool.length)]!;
    const r3 = pool[Math.floor(this.rng() * pool.length)]!;

    let multiplier = 0;
    let label = 'Leider nichts';
    if (r1 === r2 && r2 === r3) {
      if (r1 === config.slots.jackpotSymbol) {
        multiplier = config.slots.jackpotMultiplier;
        label = 'JACKPOT';
      } else {
        multiplier = config.slots.threeOfKindMultiplier;
        label = '3 Gleiche';
      }
    } else if (r1 === r2 || r2 === r3 || r1 === r3) {
      multiplier = config.slots.twoOfKindMultiplier;
      label = '2 Gleiche';
    }

    const netDelta =
      multiplier > 0 ? Math.round(parsed.amount * (multiplier - 1)) : -parsed.amount;
    const updated = this.options.store.recordGameResult(
      message.channelId,
      message.displayName,
      parsed.amount,
      netDelta,
      this.now(),
      'slots',
    );

    const deltaText =
      netDelta > 0
        ? `+${formatChatbotPoints(netDelta)}`
        : netDelta < 0
          ? `${formatChatbotPoints(netDelta)}`
          : '±0';
    this.reply(
      formatChatbotMessage(netDelta >= 0 && multiplier > 0 ? 'slots_win' : 'slots_loss', config.commandTemplates, {
        user: formatMention(message.displayName),
        reels: `${r1}|${r2}|${r3}`,
        label,
        delta: deltaText,
        amount: parsed.amount,
        currency: config.currencyName,
        points: updated.points,
      }),
      'game',
      'slots',
      message.displayName,
    );
    return true;
  }

  private handleHeist(
    message: YouTubeInnerTubeMessage,
    rawBet: string | undefined,
    config: ChatbotConfig,
  ): boolean {
    if (!config.heist.enabled) return true;
    const nowMs = this.now();

    if (!this.activeHeist && nowMs < this.heistCooldownUntilMs) {
      const waitSec = Math.ceil((this.heistCooldownUntilMs - nowMs) / 1000);
      if (this.checkUserCooldown(message.channelId, config)) {
        this.reply(
          formatChatbotMessage('heist_cooldown', config.commandTemplates, {
            user: formatMention(message.displayName),
            seconds: waitSec,
          }),
          'game',
          'heist',
          message.displayName,
        );
      }
      return true;
    }

    if (this.activeHeist?.participants.has(message.channelId)) {
      return true;
    }

    const balance = this.options.store.getPoints(message.channelId);
    const parsed = parseBetAmount(
      rawBet,
      balance,
      config.heist.minBet,
      config.heist.maxBet,
      config.currencyName,
    );
    if (!parsed.ok) {
      if (this.checkUserCooldown(message.channelId, config)) {
        this.reply(`${formatMention(message.displayName)} ${parsed.reason}`, 'game', 'heist', message.displayName);
      }
      return true;
    }

    const participant: HeistParticipant = {
      channelId: message.channelId,
      displayName: message.displayName,
      wager: parsed.amount,
    };

    if (!this.activeHeist) {
      const joinMs = Math.max(5, config.heist.joinSeconds) * 1000;
      const participants = new Map<string, HeistParticipant>();
      participants.set(participant.channelId, participant);
      const timer = setTimeout(() => {
        this.resolveHeist();
      }, joinMs);
      timer.unref?.();

      this.activeHeist = {
        startedAtMs: nowMs,
        endsAtMs: nowMs + joinMs,
        participants,
        timer,
      };
      this.reply(
        formatChatbotMessage('heist_start', config.commandTemplates, {
          user: formatMention(message.displayName),
          amount: participant.wager,
          currency: config.currencyName,
          command: `${config.commandPrefix}${getBuiltInCommandName('heist', config.commandAliases)}`,
          seconds: Math.round(joinMs / 1000),
        }),
        'heist_result',
        'heist',
        message.displayName,
      );
      return true;
    }

    const round = this.activeHeist;
    round.participants.set(participant.channelId, participant);
    // Keep direct YouTube inserts quota-neutral, even in combined output mode.
    if (config.chatProvider === 'nightbot' || config.outputMode !== 'chat') {
      this.options.emitReply({
        command: 'heist_join',
        triggeredBy: participant.displayName,
        text: formatChatbotMessage('heist_join', config.commandTemplates, {
          user: formatMention(participant.displayName),
          amount: participant.wager,
          currency: config.currencyName,
        }),
        priority: 'game',
        outputMode: config.chatProvider === 'nightbot' ? config.outputMode : 'overlay',
        isCurrent: () => this.activeHeist === round && this.now() < round.endsAtMs,
      });
    }
    return true;
  }

  private resolveHeist(): OutboundReply | null {
    const heist = this.activeHeist;
    if (!heist) return null;
    if (heist.timer) clearTimeout(heist.timer);
    this.activeHeist = null;

    const config = this.options.getConfig();
    const nowMs = this.now();
    this.heistCooldownUntilMs = nowMs + Math.max(0, config.heist.cooldownSeconds) * 1000;

    const survivors: { name: string; gain: number }[] = [];
    const total = heist.participants.size;
    const chance = Math.min(100, Math.max(0, config.heist.successChancePercent)) / 100;
    const multiplier = Math.max(1, config.heist.payoutMultiplier);

    for (const participant of heist.participants.values()) {
      const currentBalance = this.options.store.getPoints(participant.channelId);
      const effectiveWager = Math.min(participant.wager, currentBalance);
      if (effectiveWager <= 0) continue;

      const won = this.rng() < chance;
      if (won) {
        const gain = Math.round(effectiveWager * (multiplier - 1));
        this.options.store.recordGameResult(
          participant.channelId,
          participant.displayName,
          effectiveWager,
          gain,
          nowMs,
          'heist',
        );
        survivors.push({ name: participant.displayName, gain });
      } else {
        this.options.store.recordGameResult(
          participant.channelId,
          participant.displayName,
          effectiveWager,
          -effectiveWager,
          nowMs,
          'heist',
        );
      }
    }

    let text: string;
    if (survivors.length === 0) {
      text = formatChatbotMessage('heist_fail', config.commandTemplates, {
        total,
        currency: config.currencyName,
      });
    } else {
      const summary = survivors
        .slice(0, 4)
        .map((s) => `${s.name} +${formatChatbotPoints(s.gain)}`)
        .join(', ');
      const extra = survivors.length > 4 ? ` (+${survivors.length - 4})` : '';
      text = formatChatbotMessage('heist_win', config.commandTemplates, {
        survivors: survivors.length,
        total,
        summary: `${summary}${extra}`,
        currency: config.currencyName,
      });
    }

    const reply: OutboundReply = {
      text,
      priority: 'heist_result',
      command: 'heist_result',
      triggeredBy: 'heist',
    };
    this.options.emitReply(reply);
    return reply;
  }

  private handleAirdrop(message: YouTubeInnerTubeMessage, args: string[], config: ChatbotConfig): boolean {
    const rawAmount = args[0] ?? '';
    const amount = Number(rawAmount);
    if (
      args.length !== 1 ||
      !/^\d+$/.test(rawAmount) ||
      amount <= 0 ||
      amount > MAX_CHATBOT_POINT_ADJUSTMENT
    ) {
      const command = getBuiltInCommandName('airdrop', config.commandAliases);
      this.reply(
        `Nutzung: ${config.commandPrefix}${command} <Betrag von 1 bis ${formatChatbotPoints(MAX_CHATBOT_POINT_ADJUSTMENT)}>`,
        'mod',
        'airdrop',
        message.displayName,
      );
      return true;
    }

    const now = this.now();
    const recipients: string[] = [];
    for (const [channelId, { displayName, seenAt }] of this.chatters) {
      if (seenAt < now - AIRDROP_ACTIVITY_WINDOW_MS) {
        this.chatters.delete(channelId);
      } else if (isChannelAllowed(config, { channelId, displayName })) {
        recipients.push(channelId);
      }
    }

    const count = this.options.store.creditAirdrop(recipients, amount, now);
    let text = `🎁 Airdrop: ${formatChatbotPoints(amount)} ${config.currencyName} pro Kanal an ${count} aktive Chatter verteilt.`;
    if (count === 0) text = 'Airdrop: In den letzten 10 Minuten waren keine Chatter aktiv.';
    if (count === null) text = 'Airdrop fehlgeschlagen: Ein Guthaben würde den maximalen Kontostand überschreiten.';
    this.reply(text, 'mod', 'airdrop', message.displayName);
    return true;
  }

  private handleModAdjust(
    message: YouTubeInnerTubeMessage,
    args: string[],
    mode: 'add' | 'set',
    config: ChatbotConfig,
  ): boolean {
    const targetIdentifier = args.slice(0, -1).join(' ');
    const rawAmount = args.at(-1) ?? '';
    const amount = Number(rawAmount);
    const minAmount = mode === 'add' ? -MAX_CHATBOT_POINT_ADJUSTMENT : 0;
    if (
      !targetIdentifier ||
      !/^[+-]?\d+$/.test(rawAmount) ||
      !Number.isSafeInteger(amount) ||
      amount < minAmount ||
      amount > MAX_CHATBOT_POINT_ADJUSTMENT
    ) {
      const cmdName = getBuiltInCommandName(mode === 'add' ? 'addpoints' : 'setpoints', config.commandAliases);
      this.reply(
        `${formatMention(message.displayName)} Nutzung: ${config.commandPrefix}${cmdName} <Kanal-ID oder Anzeigename> <Anzahl>`,
        'mod',
        `${mode}points`,
        message.displayName,
      );
      return true;
    }

    const isChannelId = isYouTubeChannelId(targetIdentifier);
    const target = isChannelId
      ? this.options.store.get(targetIdentifier)
      : this.options.store.findByIdentifier(targetIdentifier);
    if (!target && !isChannelId) {
      this.reply(
        `${formatMention(message.displayName)} „${targetIdentifier}“ fehlt oder ist mehrdeutig. Bitte verwende die YouTube-Kanal-ID.`,
        'mod',
        `${mode}points`,
        message.displayName,
      );
      return true;
    }

    const channelId = target?.channel_id ?? targetIdentifier;
    const displayName = target?.display_name ?? channelId;
    const updated =
      mode === 'add'
        ? this.options.store.adjustPoints(channelId, displayName, amount, this.now())
        : this.options.store.setPoints(channelId, displayName, amount, this.now());

    this.reply(
      formatChatbotMessage(mode === 'add' ? 'addpoints' : 'setpoints', config.commandTemplates, {
        target: formatMention(updated.display_name),
        points: updated.points,
        currency: config.currencyName,
        amount,
      }),
      'mod',
      `${mode}points`,
      message.displayName,
    );
    return true;
  }
}
