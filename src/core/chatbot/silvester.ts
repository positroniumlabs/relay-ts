import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import { getBuiltInCommandName, resolveBuiltInCommand } from '../../shared/chatbot-commands.js';
import { formatChatbotMessage } from '../../shared/chatbot-templates.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { SilvesterBurstEvent } from '../overlays/silvester-renderer.js';
import { resolveSilvesterTargetMs } from '../overlays/silvester-renderer.js';
import type { OutboundReply } from './games.js';
import type { ChatbotPointsStore } from './points-store.js';
import type { ChatBotServiceOptions } from './service.js';
import { formatMention, type YouTubeInnerTubeMessage } from './types.js';

export type SilvesterTippMetric = 'viewers' | 'gifts';
export type SilvesterTippMode = 'duration' | 'midnight';

export interface SilvesterTippStartOptions {
  metric: SilvesterTippMetric;
  mode?: SilvesterTippMode;
  seconds?: number;
  prize?: number;
}

export interface SilvesterProstStartOptions {
  title?: string;
  seconds?: number;
  bonus?: number;
}

export interface SilvesterStatusSnapshot {
  enabled: boolean;
  rakete_count: number;
  rakete_goal: number;
  gift_rush_active: boolean;
  gift_rush_until_ms: number | null;
  prost: {
    active: boolean;
    title: string;
    participants: number;
    bonus: number;
    ends_at_ms: number;
  } | null;
  tipp: {
    active: boolean;
    metric: SilvesterTippMetric;
    mode: SilvesterTippMode;
    prompt: string;
    prize: number;
    entries: number;
    current_value: number;
    ends_at_ms: number;
  } | null;
}

interface OracleFigure {
  symbol: string;
  figure: string;
  tier: 'low' | 'mid' | 'high';
  prophecy: (room: { streamer: string; viewers: number | null }) => string;
}

const ORACLE_FIGURES: readonly OracleFigure[] = [
  {
    symbol: '👑',
    figure: 'Krone',
    tier: 'high',
    prophecy: ({ streamer }) => `Du regierst 2027 den Chat bei ${streamer} – pure VIP-Energie!`,
  },
  {
    symbol: '🍀',
    figure: 'Kleeblatt',
    tier: 'high',
    prophecy: ({ viewers }) =>
      viewers !== null
        ? `Unter ${formatChatbotPoints(viewers)} Live-Zuschauern zieht das Glück genau dich an!`
        : 'Vierblättriges Neujahrsglück – dein nächster Einsatz glänzt!',
  },
  {
    symbol: '🚀',
    figure: 'Rakete',
    tier: 'high',
    prophecy: ({ streamer }) => `Steil nach oben! ${streamer} und du starten mit Vollschub ins neue Jahr!`,
  },
  {
    symbol: '💎',
    figure: 'Diamant',
    tier: 'high',
    prophecy: () => 'Seltener Fund! Im neuen Jahr funkeln nicht nur die Gifts im Live-Raum.',
  },
  {
    symbol: '🐉',
    figure: 'Drache',
    tier: 'mid',
    prophecy: ({ streamer }) => `Mut & Feuerkraft – bei ${streamer} wird das neue Jahr legendär!`,
  },
  {
    symbol: '🥂',
    figure: 'Sektkelch',
    tier: 'mid',
    prophecy: () => 'Gute Gesellschaft und volle Gläser – auf viele gemeinsame Streams!',
  },
  {
    symbol: '⭐',
    figure: 'Stern',
    tier: 'mid',
    prophecy: ({ viewers }) =>
      viewers !== null
        ? `Ein heller Stern über dem Live-Raum (${formatChatbotPoints(viewers)} Zuschauer)!`
        : 'Ein Glücksstern begleitet deine nächsten Chat-Spiele.',
  },
  {
    symbol: '🍄',
    figure: 'Glückspilz',
    tier: 'mid',
    prophecy: () => 'Unerwartete Treffer warten schon – bleib im Chat aufmerksam!',
  },
  {
    symbol: '🐟',
    figure: 'Fisch',
    tier: 'low',
    prophecy: () => 'Du schwimmst entspannt durch alle Wellen – ruhige Hand, klare Siege.',
  },
  {
    symbol: '⚓',
    figure: 'Anker',
    tier: 'low',
    prophecy: ({ streamer }) => `Treuer Stammgast bei ${streamer} – Beständigkeit zahlt sich aus!`,
  },
  {
    symbol: '🎭',
    figure: 'Maske',
    tier: 'low',
    prophecy: () => 'Plot-Twist im Live-Raum! Erwarte heute noch eine echte Überraschung.',
  },
  {
    symbol: '🦉',
    figure: 'Eule',
    tier: 'low',
    prophecy: () => 'Nachteulen-Weisheit: Wer bis Mitternacht durchhält, räumt doppelt ab!',
  },
];

const GIFT_RUSH_DURATION_MS = 30_000;
const CASUAL_PROST_COOLDOWN_MS = 30 * 60_000;

interface ProstRound {
  title: string;
  bonus: number;
  deadline: number;
  participants: Map<string, string>;
  timer: NodeJS.Timeout;
}

interface TippRound {
  metric: SilvesterTippMetric;
  mode: SilvesterTippMode;
  prompt: string;
  prize: number;
  deadline: number;
  startedAt: number;
  giftsCounted: number;
  entries: Map<string, { name: string; guess: number }>;
  timer: NodeJS.Timeout;
}

/**
 * Festive New Year's Eve games tightly integrated with the TikTok Live Room
 * (viewers, gifts) and RELAY's Skia firework/champagne overlay engine.
 */
export class SilvesterGames {
  private raketeCount = 0;
  private readonly raketeShooters = new Map<string, string>();
  private giftRushUntilMs = 0;
  private giftRushTimer?: NodeJS.Timeout;
  private prostRound?: ProstRound;
  private tippRound?: TippRound;
  private midnightTimer?: NodeJS.Timeout;
  private lastMidnightTriggeredYear = 0;
  private burstSeq = 0;
  private readonly cooldowns = new Map<string, number>();
  private readonly visibleOverlays = new Set<'prost' | 'tipp'>();
  private readonly seenGiftIds = new Set<string>();
  private readonly rng: () => number;

  constructor(
    private readonly options: ChatBotServiceOptions,
    private readonly store: ChatbotPointsStore,
    private readonly active: () => boolean,
    private readonly emit: (reply: OutboundReply) => void,
    private readonly now: () => number,
    random?: () => number,
  ) {
    this.rng = random ?? Math.random;
  }

  private get settings() {
    return this.options.getSettings();
  }

  private get cfg() {
    return this.settings.silvester;
  }

  private command(id: 'rakete' | 'prost' | 'orakel' | 'silvestertipp'): string {
    return this.settings.command_prefix + getBuiltInCommandName(id, this.settings.command_aliases);
  }

  private safe(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.options.logger.warn({ err }, 'Silvester game failed');
    }
  }

  private send(
    command: string,
    text: string,
    triggeredBy = 'RELAY',
    priority: OutboundReply['priority'] = 'game',
    outputMode?: OutboundReply['outputMode'],
  ): void {
    this.safe(() => this.emit({ command, text, triggeredBy, priority, outputMode }));
  }

  private triggerBurst(
    kind: SilvesterBurstEvent['kind'],
    opts?: { label?: string; color?: string; count?: number },
  ): void {
    this.safe(() => {
      this.options.emitSilvesterBurst?.({
        id: `sb-${this.now()}-${++this.burstSeq}`,
        kind,
        label: opts?.label,
        color: opts?.color,
        count: opts?.count,
        triggeredAtMs: this.now(),
      });
    });
  }

  publishBarometer(): void {
    this.safe(() => {
      const now = this.now();
      this.options.emitSilvesterBarometer?.({
        count: this.raketeCount,
        goal: Math.max(2, this.cfg.rakete_salvo_goal),
        giftRushActive: now < this.giftRushUntilMs,
      });
    });
  }

  private currentRoomInfo(): { streamer: string; viewers: number | null } {
    const relay = this.options.relayStatus?.();
    const streamer =
      relay?.active_streamer_name?.trim() ||
      'dem Live-Raum';
    const rawViewers = relay?.chat?.viewers;
    const viewers =
      typeof rawViewers === 'number' && Number.isFinite(rawViewers) && rawViewers >= 0
        ? Math.round(rawViewers)
        : null;
    return { streamer, viewers };
  }

  private liveOverlay(
    id: 'prost' | 'tipp',
    deadline: number | undefined,
    text = '',
    progress?: number,
  ): void {
    const show = Boolean(deadline) && this.settings.output_mode !== 'chat';
    if (show) this.visibleOverlays.add(id);
    if (show || this.visibleOverlays.delete(id)) {
      this.safe(() =>
        this.options.emitOverlayToast?.({
          id: `chatbot-silvester-${id}`,
          command: id === 'prost' ? 'prost' : 'silvestertipp',
          triggeredBy: 'RELAY',
          priority: 'game',
          text,
          durationMs: 0,
          live: { deadlineMs: deadline, progress },
          dismiss: !show,
        }),
      );
    }
  }

  status(): SilvesterStatusSnapshot {
    const now = this.now();
    const cfg = this.cfg;
    const giftRushActive = now < this.giftRushUntilMs;
    const room = this.currentRoomInfo();
    return {
      enabled: cfg.enabled,
      rakete_count: this.raketeCount,
      rakete_goal: cfg.rakete_salvo_goal,
      gift_rush_active: giftRushActive,
      gift_rush_until_ms: giftRushActive ? this.giftRushUntilMs : null,
      prost: this.prostRound
        ? {
            active: true,
            title: this.prostRound.title,
            participants: this.prostRound.participants.size,
            bonus: this.prostRound.bonus,
            ends_at_ms: this.prostRound.deadline,
          }
        : null,
      tipp: this.tippRound
        ? {
            active: true,
            metric: this.tippRound.metric,
            mode: this.tippRound.mode,
            prompt: this.tippRound.prompt,
            prize: this.tippRound.prize,
            entries: this.tippRound.entries.size,
            current_value:
              this.tippRound.metric === 'gifts'
                ? this.tippRound.giftsCounted
                : (room.viewers ?? 0),
            ends_at_ms: this.tippRound.deadline,
          }
        : null,
    };
  }

  reconcile(connected: boolean, stop = false): void {
    clearInterval(this.midnightTimer);
    this.midnightTimer = undefined;
    const cfg = this.cfg;
    if (stop || !cfg.enabled || !cfg.prost) {
      this.finishProst(true);
    } else if (this.prostRound) {
      this.updateProstOverlay();
    }
    if (stop || !cfg.enabled || !cfg.silvestertipp) {
      this.finishTipp(true);
    } else if (this.tippRound) {
      this.updateTippOverlay();
    }
    if (stop) {
      this.cooldowns.clear();
      this.giftRushUntilMs = 0;
      clearTimeout(this.giftRushTimer);
      this.giftRushTimer = undefined;
      this.publishBarometer();
      return;
    }
    this.publishBarometer();
    if (connected && cfg.enabled && cfg.prost && cfg.prost_midnight_auto) {
      this.midnightTimer = setInterval(() => this.safe(() => this.checkMidnightProst()), 5_000).unref();
    }
  }

  private checkMidnightProst(): void {
    const cfg = this.cfg;
    if (!this.active() || !cfg.enabled || !cfg.prost || !cfg.prost_midnight_auto) return;
    if (this.prostRound) return;
    const now = this.now();
    const d = new Date(now);
    if (d.getMonth() === 0 && d.getDate() === 1 && d.getHours() === 0 && d.getMinutes() < 2) {
      const year = d.getFullYear();
      if (this.lastMidnightTriggeredYear === year) return;
      this.lastMidnightTriggeredYear = year;
      this.startProst({
        title: `FROHES NEUES JAHR ${year}!`,
        seconds: cfg.prost_window_seconds,
        bonus: cfg.prost_bonus * 2,
      });
    }
  }

  /** Called when a TikTok Live-Room gift arrives; powers Gift-Rush and Live-Room gift prediction. */
  onGift(event: Pick<GiftAlertEvent, 'id' | 'coins' | 'is_test' | 'count'>): void {
    this.safe(() => {
      if (!event.id || event.is_test || this.seenGiftIds.has(event.id)) return;
      this.seenGiftIds.add(event.id);
      if (this.seenGiftIds.size > 512) {
        const first = this.seenGiftIds.values().next().value;
        if (first) this.seenGiftIds.delete(first);
      }
      if (!this.active() || !this.cfg.enabled) return;
      const now = this.now();
      if (Number.isFinite(event.coins) && event.coins >= 10) {
        this.giftRushUntilMs = Math.max(this.giftRushUntilMs, now + GIFT_RUSH_DURATION_MS);
        clearTimeout(this.giftRushTimer);
        this.giftRushTimer = setTimeout(
          () => this.publishBarometer(),
          Math.max(50, this.giftRushUntilMs - now + 20),
        ).unref();
        this.publishBarometer();
      }
      if (this.tippRound && this.tippRound.metric === 'gifts' && now < this.tippRound.deadline) {
        const add = Number.isFinite(event.count) && event.count > 0 ? Math.round(event.count) : 1;
        this.tippRound.giftsCounted += add;
        this.updateTippOverlay();
      }
    });
  }

  startProst(opts: SilvesterProstStartOptions = {}): boolean {
    const cfg = this.cfg;
    if (!this.active() || !cfg.enabled || !cfg.prost || this.prostRound) return false;
    const now = this.now();
    const seconds = Math.max(15, Math.min(300, Math.round(opts.seconds ?? cfg.prost_window_seconds)));
    const bonus = Math.max(1, Math.min(100_000, Math.round(opts.bonus ?? cfg.prost_bonus)));
    const title = (opts.title?.trim() || 'Silvester-Anstoßen!').slice(0, 60);
    const deadline = now + seconds * 1000;
    this.prostRound = {
      title,
      bonus,
      deadline,
      participants: new Map(),
      timer: setTimeout(() => this.safe(() => this.finishProst(false)), seconds * 1000).unref(),
    };
    this.triggerBurst('champagne', { label: `🥂 ${title}`, count: 36 });
    this.updateProstOverlay();
    const room = this.currentRoomInfo();
    const roomNote = room.viewers && room.viewers >= 25 ? ' + Live-Raum-Bonus' : '';
    this.send(
      'prost',
      formatChatbotMessage('silvester_prost_open', this.settings.command_templates, {
        title,
        command: this.command('prost'),
        seconds,
        points: bonus,
        currency: this.settings.currency_name,
        room_note: roomNote,
      }),
      'RELAY',
      'heist_result',
    );
    return true;
  }

  private updateProstOverlay(): void {
    const round = this.prostRound;
    if (!round) {
      this.liveOverlay('prost', undefined);
      return;
    }
    const remSec = Math.max(0, Math.ceil((round.deadline - this.now()) / 1000));
    this.liveOverlay(
      'prost',
      round.deadline,
      `🥂 ${round.title} · ${this.command('prost')} · ${round.participants.size} dabei (${remSec}s)`,
    );
  }

  private finishProst(cancel: boolean): void {
    const round = this.prostRound;
    if (!round) return;
    this.prostRound = undefined;
    clearTimeout(round.timer);
    this.liveOverlay('prost', undefined);
    if (cancel) return;
    const room = this.currentRoomInfo();
    const viewerBonus = room.viewers ? Math.min(round.bonus, Math.floor(room.viewers / 25)) : 0;
    const totalPerUser = round.bonus + viewerBonus;
    const now = this.now();
    for (const [channelId, displayName] of round.participants) {
      this.store.adjustPoints(channelId, displayName, totalPerUser, now, 'silvester_prost');
    }
    if (round.participants.size > 0) {
      this.triggerBurst('mega_salvo', {
        label: `🥂 PROST! (${round.participants.size}×)`,
        count: 6,
      });
    }
    this.send(
      'prost',
      formatChatbotMessage('silvester_prost_end', this.settings.command_templates, {
        participants: round.participants.size,
        points: totalPerUser,
        currency: this.settings.currency_name,
      }),
      'RELAY',
      'heist_result',
    );
  }

  startTipp(opts: SilvesterTippStartOptions): boolean {
    const cfg = this.cfg;
    if (!this.active() || !cfg.enabled || !cfg.silvestertipp || this.tippRound) return false;
    const now = this.now();
    const mode: SilvesterTippMode = opts.mode ?? 'duration';
    const metric: SilvesterTippMetric = opts.metric;
    let durationMs: number;
    let durationLabel: string;
    if (mode === 'midnight') {
      const target = resolveSilvesterTargetMs(now, '', 120);
      const diff = target.targetMs - now;
      if (diff < 15_000 || diff > 24 * 3600 * 1000) {
        return false;
      }
      durationMs = diff;
      durationLabel = `bis 00:00 (${target.targetYear})`;
    } else {
      const seconds = Math.max(30, Math.min(3600, Math.round(opts.seconds ?? 180)));
      durationMs = seconds * 1000;
      durationLabel = seconds >= 60 ? `${Math.round(seconds / 60)} Min.` : `${seconds} s`;
    }
    const prize = Math.max(1, Math.min(1_000_000, Math.round(opts.prize ?? cfg.tipp_prize)));
    const prompt =
      metric === 'gifts'
        ? 'Wie viele TikTok-Gifts kommen im Live-Raum rein?'
        : mode === 'midnight'
          ? 'Wie viele TikTok-Zuschauer sind um 00:00 im Live-Raum?'
          : 'Wie viele TikTok-Zuschauer hat der Live-Raum am Rundenende?';
    this.tippRound = {
      metric,
      mode,
      prompt,
      prize,
      startedAt: now,
      deadline: now + durationMs,
      giftsCounted: 0,
      entries: new Map(),
      timer: setTimeout(() => this.safe(() => this.finishTipp(false)), durationMs).unref(),
    };
    this.updateTippOverlay();
    this.send(
      'silvestertipp',
      formatChatbotMessage('silvester_tipp_open', this.settings.command_templates, {
        prompt,
        command: this.command('silvestertipp'),
        duration: durationLabel,
        prize,
        currency: this.settings.currency_name,
      }),
      'RELAY',
      'heist_result',
    );
    return true;
  }

  stopTipp(resolve = true): boolean {
    if (!this.tippRound) return false;
    this.finishTipp(!resolve);
    return true;
  }

  private updateTippOverlay(): void {
    const round = this.tippRound;
    if (!round) {
      this.liveOverlay('tipp', undefined);
      return;
    }
    const now = this.now();
    const total = Math.max(1, round.deadline - round.startedAt);
    const progress = Math.max(0, Math.min(1, (round.deadline - now) / total));
    const room = this.currentRoomInfo();
    const liveVal =
      round.metric === 'gifts'
        ? `${formatChatbotPoints(round.giftsCounted)} Gifts`
        : room.viewers !== null
          ? `${formatChatbotPoints(room.viewers)} Zuschauer`
          : 'Zuschauer';
    this.liveOverlay(
      'tipp',
      round.deadline,
      `🎯 ${round.prompt} · Aktuell: ${liveVal} · ${round.entries.size} Tipps (${this.command('silvestertipp')} <Zahl>)`,
      progress,
    );
  }

  private finishTipp(cancel: boolean): void {
    const round = this.tippRound;
    if (!round) return;
    this.tippRound = undefined;
    clearTimeout(round.timer);
    this.liveOverlay('tipp', undefined);
    if (cancel) return;
    const room = this.currentRoomInfo();
    const actual = round.metric === 'gifts' ? round.giftsCounted : (room.viewers ?? 0);
    const metricLabel = round.metric === 'gifts' ? 'Gifts' : 'Zuschauer';
    if (round.entries.size === 0) {
      this.send(
        'silvestertipp',
        formatChatbotMessage('silvester_tipp_empty', this.settings.command_templates, {
          actual: formatChatbotPoints(actual),
          metric: metricLabel,
        }),
        'RELAY',
        'heist_result',
      );
      return;
    }

    let bestDiff = Infinity;
    const winners: Array<{ channelId: string; name: string; guess: number }> = [];
    for (const [channelId, entry] of round.entries) {
      const diff = Math.abs(entry.guess - actual);
      if (diff < bestDiff) {
        bestDiff = diff;
        winners.length = 0;
        winners.push({ channelId, name: entry.name, guess: entry.guess });
      } else if (diff === bestDiff) {
        winners.push({ channelId, name: entry.name, guess: entry.guess });
      }
    }
    const now = this.now();
    const perWinner = Math.max(1, Math.floor(round.prize / Math.max(1, winners.length)));
    for (const w of winners) {
      this.store.adjustPoints(w.channelId, w.name, perWinner, now, 'silvester_tipp');
    }
    const winnerText = winners.map((w) => formatMention(w.name)).join(', ');
    this.triggerBurst('mega_salvo', {
      label: `🎯 ${winners[0]?.name ?? 'Sieger'} (+${formatChatbotPoints(perWinner)})`,
      count: 6,
    });
    this.send(
      'silvestertipp',
      formatChatbotMessage('silvester_tipp_win', this.settings.command_templates, {
        actual: formatChatbotPoints(actual),
        metric: metricLabel,
        winners: winnerText,
        guess: formatChatbotPoints(winners[0]!.guess),
        prize: perWinner,
        currency: this.settings.currency_name,
      }),
      'RELAY',
      'heist_result',
    );
  }

  private canUseCooldown(key: string, cooldownMs: number, now: number): boolean {
    if ((this.cooldowns.get(key) ?? 0) > now) return false;
    this.cooldowns.set(key, now + cooldownMs);
    if (this.cooldowns.size > 5000) {
      const first = this.cooldowns.keys().next().value;
      if (first) this.cooldowns.delete(first);
    }
    return true;
  }

  handleMessage(msg: YouTubeInnerTubeMessage): boolean {
    const cfg = this.cfg;
    if (!this.active() || !cfg.enabled) return false;
    const text = msg.text.trim();
    const prefix = this.settings.command_prefix;
    if (!text.startsWith(prefix)) return false;
    const parts = text.slice(prefix.length).trim().split(/\s+/);
    const id = resolveBuiltInCommand(parts[0], this.settings.command_aliases);
    if (id !== 'rakete' && id !== 'prost' && id !== 'orakel' && id !== 'silvestertipp') {
      return false;
    }
    if (!cfg[id]) return false;

    const args = parts.slice(1);
    const now = this.now();
    this.safe(() => {
      if (id === 'rakete') this.handleRakete(msg, args, now);
      else if (id === 'prost') this.handleProst(msg, now);
      else if (id === 'orakel') this.handleOrakel(msg, now);
      else if (id === 'silvestertipp') this.handleTipp(msg, args[0], now);
    });
    return true;
  }

  private handleRakete(msg: YouTubeInnerTubeMessage, args: string[], now: number): void {
    const cfg = this.cfg;
    const cdMs = Math.max(3, this.settings.user_cooldown_seconds) * 1000;
    if (!this.canUseCooldown(`rakete:${msg.channelId}`, cdMs, now)) return;

    const cost = cfg.rakete_cost;
    if (cost > 0 && this.store.getPoints(msg.channelId) < cost) {
      this.send(
        'rakete',
        `${formatMention(msg.displayName)} Zu wenig ${this.settings.currency_name} (Rakete kostet ${formatChatbotPoints(cost)}).`,
        msg.displayName,
        'info',
      );
      return;
    }
    if (cost > 0) {
      this.store.adjustPoints(msg.channelId, msg.displayName, -cost, now, 'silvester_rakete');
    }

    const rawNote = args.join(' ').trim().slice(0, 28);
    const isRush = now < this.giftRushUntilMs;
    const luckyChance = isRush ? 0.25 : 0.12;
    let luckyBonus = 0;
    if (this.rng() < luckyChance) {
      luckyBonus = Math.max(15, cost * 2);
      this.store.adjustPoints(msg.channelId, msg.displayName, luckyBonus, now, 'silvester_rakete');
    }

    this.raketeCount += 1;
    this.raketeShooters.set(msg.channelId, msg.displayName);

    const burstLabel = rawNote
      ? `🎆 ${msg.displayName}: ${rawNote}`
      : `🎆 ${msg.displayName}`;
    this.triggerBurst('firework', {
      label: burstLabel,
      count: luckyBonus > 0 || isRush ? 2 : 1,
    });

    const goal = Math.max(2, cfg.rakete_salvo_goal);
    const hitGoal = this.raketeCount >= goal;
    const displayCount = Math.min(this.raketeCount, goal);

    this.send(
      'rakete',
      formatChatbotMessage('silvester_rakete', this.settings.command_templates, {
        user: formatMention(msg.displayName),
        note: rawNote ? ` · „${rawNote}“` : '',
        count: displayCount,
        goal,
        bonus:
          luckyBonus > 0
            ? ` ✨ Sternschnuppe +${formatChatbotPoints(luckyBonus)} ${this.settings.currency_name}!`
            : isRush
              ? ' ⚡ Gift-Rausch aktiv!'
              : '',
        cost,
        currency: this.settings.currency_name,
      }),
      msg.displayName,
      'game',
    );

    if (hitGoal) {
      const shooters = [...this.raketeShooters.entries()];
      this.raketeCount = 0;
      this.raketeShooters.clear();
      const bonus = cfg.rakete_salvo_bonus;
      if (bonus > 0) {
        for (const [channelId, displayName] of shooters) {
          this.store.adjustPoints(channelId, displayName, bonus, now, 'silvester_salvo');
        }
      }
      this.triggerBurst('mega_salvo', {
        label: '🎇 MEGA-SALVE! 🎆',
        count: 7,
      });
      this.send(
        'rakete',
        formatChatbotMessage('silvester_salvo', this.settings.command_templates, {
          participants: shooters.length,
          bonus,
          currency: this.settings.currency_name,
        }),
        'RELAY',
        'heist_result',
      );
    }
    this.publishBarometer();
  }

  private handleProst(msg: YouTubeInnerTubeMessage, now: number): void {
    const round = this.prostRound;
    if (round && now < round.deadline) {
      if (round.participants.has(msg.channelId)) return;
      round.participants.set(msg.channelId, msg.displayName);
      this.triggerBurst('champagne', { label: `🥂 ${msg.displayName}`, count: 22 });
      this.updateProstOverlay();
      return;
    }
    if (!this.canUseCooldown(`prost-casual:${msg.channelId}`, CASUAL_PROST_COOLDOWN_MS, now)) {
      return;
    }
    this.triggerBurst('champagne', { label: `🥂 ${msg.displayName}`, count: 20 });
    this.send(
      'prost',
      `🥂 ${formatMention(msg.displayName)} hebt das Glas – Prost auf das neue Jahr!`,
      msg.displayName,
      'info',
    );
  }

  private handleOrakel(msg: YouTubeInnerTubeMessage, now: number): void {
    const cfg = this.cfg;
    const cdMs = Math.max(1, cfg.orakel_cooldown_minutes) * 60_000;
    if (!this.canUseCooldown(`orakel:${msg.channelId}`, cdMs, now)) return;

    const index = Math.floor(this.rng() * ORACLE_FIGURES.length);
    const figure = ORACLE_FIGURES[index] ?? ORACLE_FIGURES[0]!;
    const room = this.currentRoomInfo();
    const maxBonus = Math.max(0, cfg.orakel_max_bonus);
    let bonus = 0;
    if (maxBonus > 0) {
      const baseRatio =
        figure.tier === 'high'
          ? 0.65 + this.rng() * 0.35
          : figure.tier === 'mid'
            ? 0.3 + this.rng() * 0.35
            : 0.1 + this.rng() * 0.2;
      bonus = Math.max(1, Math.round(maxBonus * baseRatio));
      this.store.adjustPoints(msg.channelId, msg.displayName, bonus, now, 'silvester_orakel');
    }

    if (figure.tier === 'high') {
      this.triggerBurst('firework', {
        label: `${figure.symbol} ${msg.displayName}`,
        count: 1,
      });
    }

    this.send(
      'orakel',
      formatChatbotMessage('silvester_orakel', this.settings.command_templates, {
        user: formatMention(msg.displayName),
        symbol: figure.symbol,
        figure: figure.figure,
        prophecy: figure.prophecy(room),
        bonus:
          bonus > 0
            ? ` (+${formatChatbotPoints(bonus)} ${this.settings.currency_name})`
            : '',
        currency: this.settings.currency_name,
      }),
      msg.displayName,
      'game',
    );
  }

  private handleTipp(msg: YouTubeInnerTubeMessage, rawArg: string | undefined, now: number): void {
    const round = this.tippRound;
    if (!round || now >= round.deadline) {
      if (!this.canUseCooldown(`tipp-closed:${msg.channelId}`, 15_000, now)) return;
      this.send(
        'silvestertipp',
        `${formatMention(msg.displayName)} Aktuell läuft kein Live-Raum-Tipp.`,
        msg.displayName,
        'info',
      );
      return;
    }
    if (!rawArg || !/^\d{1,8}$/.test(rawArg)) {
      if (!this.canUseCooldown(`tipp-usage:${msg.channelId}`, 15_000, now)) return;
      this.send(
        'silvestertipp',
        `${formatMention(msg.displayName)} Bitte eine Zahl tippen, z. B. ${this.command('silvestertipp')} 250.`,
        msg.displayName,
        'info',
      );
      return;
    }
    const guess = Number(rawArg);
    round.entries.set(msg.channelId, { name: msg.displayName, guess });
    this.updateTippOverlay();
  }
}
