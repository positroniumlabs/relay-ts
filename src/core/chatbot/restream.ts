import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import { getBuiltInCommandName, resolveBuiltInCommand } from '../../shared/chatbot-commands.js';
import { formatChatbotMessage } from '../../shared/chatbot-templates.js';
import { resolveMatchStartTimeMs, type MatchSnapshot } from '../earnings/match.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { ChatBotServiceOptions } from './service.js';
import type { ChatbotPointsStore } from './points-store.js';
import type { OutboundReply } from './games.js';
import { formatMention, type YouTubeInnerTubeMessage } from './types.js';

type Bet = { reservation: number; side: number; amount: number; name: string };
type Round = {
  key: string;
  sides: string[];
  started: number;
  deadline: number;
  updated: number;
  bets: Map<string, Bet>;
  timer: NodeJS.Timeout;
  cutoffTimer?: NodeJS.Timeout;
};

function normHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

function fmtHandle(raw: string): string {
  const clean = raw.trim().replace(/^@+/, '');
  return clean ? `@${clean}` : raw;
}

function formatMinutes(minutes: number): string {
  return String(Math.round(minutes * 100) / 100).replace('.', ',');
}

export class RestreamBridge {
  private round?: Round;
  private rain?: { until: number; users: Map<string, string>; timer: NodeJS.Timeout };
  private watcher?: NodeJS.Timeout;
  private lastSource?: string;
  private readonly closed = new Set<string>();
  private readonly gifts = new Set<string>();
  private readonly cooldown = new Map<string, number>();

  constructor(
    private options: ChatBotServiceOptions,
    private store: ChatbotPointsStore,
    private active: () => boolean,
    private emit: (reply: OutboundReply) => void,
    private now: () => number,
  ) {}

  private safe(fn: () => void) {
    try {
      fn();
    } catch (err) {
      this.options.logger.warn({ err }, 'Chatbot restream event failed');
    }
  }

  private send(
    command: string,
    text: string,
    priority: OutboundReply['priority'] = 'heist_result',
    triggeredBy = 'RELAY',
  ) {
    this.safe(() => this.emit({ command, text, priority, triggeredBy }));
  }

  private trigger(id: 'claim' | 'wette') {
    const cfg = this.options.getSettings();
    return cfg.command_prefix + getBuiltInCommandName(id, cfg.command_aliases);
  }

  private betGraceMs(): number {
    const delaySeconds = this.options.relayStatus?.()?.relay?.delay_seconds ?? 0;
    const seconds = Math.max(5, Number.isFinite(delaySeconds) && delaySeconds > 0 ? delaySeconds : 0);
    return Math.round(seconds * 1000);
  }

  private remember(set: Set<string>, key: string) {
    set.add(key);
    if (set.size > 512) set.delete(set.values().next().value!);
  }

  reconcile(stop = false) {
    const cfg = this.options.getSettings().restream;
    if (stop || !cfg.wette) this.finish(0, false);
    else if (!this.round && this.active()) {
      const current = this.options.currentMatch?.();
      if (current && current.active && current.status === 'active') {
        this.match(current);
      }
    }
    if ((stop || !cfg.claim) && this.rain) {
      clearTimeout(this.rain.timer);
      this.rain = undefined;
    }
    if (stop || !cfg.announce) {
      clearInterval(this.watcher);
      this.watcher = undefined;
      this.lastSource = undefined;
    } else if (!this.watcher && this.active()) {
      const check = () =>
        this.safe(() => {
          if (!this.active()) return;
          const state = this.options.playback?.();
          if (!state?.playing || state.paused || !state.current || state.current.kind === 'screen')
            return;
          if (state.current.channel === this.lastSource) return;
          this.lastSource = state.current.channel;
          this.send(
            'streamer',
            formatChatbotMessage('streamer_announce', this.options.getSettings().command_templates, {
              label: state.current.label,
            }),
            'info',
          );
        });
      check();
      this.watcher = setInterval(check, 2000).unref();
    }
    if (stop) this.cooldown.clear();
  }

  match(m: MatchSnapshot) {
    this.safe(() => {
      if (!this.active() || !this.options.getSettings().restream.wette) return;
      const key = JSON.stringify([m.streamer_id, m.battle_id]);
      if (this.closed.has(key)) return;
      const now = this.now();
      const rawSides = m.self?.username ? [m.self, ...m.opponents] : [];
      const sideHandles = rawSides.map((p) => p.username.trim()).filter(Boolean);
      const uniqueSideNorms = new Set(sideHandles.map(normHandle));
      const supportsBetting = m.mode === '1v1' || m.mode === '2v2' || m.mode === 'team';
      if (this.round && this.round.key !== key) this.finish(0, false);
      if (
        !m.battle_id ||
        !m.streamer_id ||
        !m.self?.username ||
        sideHandles.length < 2 ||
        sideHandles.length > 4 ||
        uniqueSideNorms.size !== sideHandles.length ||
        !supportsBetting ||
        m.status === 'idle'
      ) {
        this.finish(0, false);
        return;
      }
      const effectiveUpdated =
        m.updated_at_ms > 0 && Math.abs(now - m.updated_at_ms) <= 30_000
          ? m.updated_at_ms
          : now;
      const round = this.round;
      if (round) {
        if (normHandle(round.sides[0]!) !== normHandle(m.self.username)) {
          return this.finish(0, false);
        }
        const incomingOppNorms = new Set(m.opponents.map((o) => normHandle(o.username)));
        const roundOppNorms = round.sides.slice(1).map(normHandle);
        if (round.sides.length === 2 && m.opponents.length === 1) {
          if (roundOppNorms[0] !== normHandle(m.opponents[0]!.username)) {
            if (round.sides[1] === 'opponent' && m.opponents[0]!.username !== 'opponent') {
              round.sides[1] = m.opponents[0]!.username;
            } else {
              return this.finish(0, false);
            }
          }
        } else if (
          roundOppNorms.some((h) => !incomingOppNorms.has(h)) ||
          incomingOppNorms.size !== roundOppNorms.length
        ) {
          // Allow a late-joining participant in multi-way battles before any bets are placed.
          if (
            round.bets.size === 0 &&
            m.status === 'active' &&
            sideHandles.length <= 4 &&
            roundOppNorms.every((h) => incomingOppNorms.has(h))
          ) {
            const existing = new Set(round.sides.map(normHandle));
            for (const o of m.opponents) {
              if (!existing.has(normHandle(o.username))) {
                round.sides.push(o.username.trim());
                existing.add(normHandle(o.username));
              }
            }
          } else {
            return this.finish(0, false);
          }
        }
        round.updated = Math.max(round.updated, effectiveUpdated);
        if (m.cancelled) {
          return this.finish(
            0,
            true,
            formatChatbotMessage('wette_cancelled', this.options.getSettings().command_templates),
          );
        }
        if (m.status === 'finished' || m.status === 'punish') {
          if (round.sides.length === 2) {
            const opponent = m.opponents[0]!;
            // Both providers may synthesize 0:0 when final scores are missing;
            // a single-sided 0 (e.g. 60:0) is a legitimate win.
            if (!m.self.score && !opponent.score) return this.finish(0, true);
            const diff = m.self.score - opponent.score;
            if (diff === 0 || m.outcome === 'tie') return this.finish(0, true);
            return this.finish(diff > 0 ? 1 : 2, true);
          }
          const scoreByHandle = new Map(rawSides.map((p) => [normHandle(p.username), p.score]));
          const ranked = round.sides
            .map((h, idx) => ({ side: idx + 1, score: scoreByHandle.get(normHandle(h)) ?? 0 }))
            .sort((a, b) => b.score - a.score);
          const winner =
            ranked[0] && ranked[0].score > 0 && ranked[0].score > (ranked[1]?.score ?? 0)
              ? ranked[0].side
              : 0;
          return this.finish(winner, true);
        }
        if (!m.active) {
          this.finish(0, false);
          return;
        }
        if (now >= round.deadline) {
          round.deadline = now + 60_000;
          clearTimeout(round.timer);
          round.timer = setTimeout(() => this.finish(0, true), 90_000).unref();
        }
        return;
      }
      if (m.cancelled || m.status !== 'active' || !m.active) {
        this.remember(this.closed, key);
        return;
      }
      const started = resolveMatchStartTimeMs(m, now);
      let deadline = m.ends_at
        ? Date.parse(m.ends_at)
        : m.started_at && m.duration_seconds
          ? Date.parse(m.started_at) + m.duration_seconds * 1000
          : now + 300000;
      if (!Number.isFinite(deadline) || deadline > now + 3600000) return;
      if (deadline <= now) deadline = now + 120_000;
      const roundRef: Round = {
        key,
        sides: sideHandles,
        started,
        deadline,
        updated: effectiveUpdated,
        bets: new Map(),
        timer: setTimeout(() => this.finish(0, true), deadline - now + 30000).unref(),
      };
      this.round = roundRef;
      const cutoffMinutes = this.options.getSettings().restream.bet_cutoff_minutes;
      const cutoffMs = cutoffMinutes > 0 ? Math.round(cutoffMinutes * 60_000) : 0;
      if (cutoffMs > 0 && now - started >= cutoffMs) {
        return;
      }
      if (cutoffMs > 0) {
        const remainingCutoffMs = Math.max(1, started + cutoffMs - now);
        roundRef.cutoffTimer = setTimeout(() => {
          this.safe(() => {
            if (
              this.round !== roundRef ||
              !this.active() ||
              !this.options.getSettings().restream.wette
            ) {
              return;
            }
            roundRef.cutoffTimer = undefined;
            const cfg = this.options.getSettings();
            const liveCutoff = cfg.restream.bet_cutoff_minutes;
            if (liveCutoff <= 0) return;
            if (cfg.chat_provider === 'nightbot' && cfg.output_mode !== 'overlay') {
              this.emit({
                command: 'wette',
                text: formatChatbotMessage('wette_cutoff', cfg.command_templates, {
                  minutes: formatMinutes(liveCutoff),
                }),
                priority: 'heist_result',
                triggeredBy: 'RELAY',
                outputMode: cfg.output_mode,
                isCurrent: () => this.round === roundRef && this.now() < roundRef.deadline,
              });
            }
          });
        }, remainingCutoffMs).unref();
      }
      const sideList = sideHandles.map((h, idx) => `${idx + 1} = ${fmtHandle(h)}`).join(', ');
      const sideRange = sideHandles.length === 2 ? '<1|2>' : `<1–${sideHandles.length}>`;
      const cutoffNote =
        cutoffMinutes > 0 ? ` · Annahme bis ${formatMinutes(cutoffMinutes)} Min.` : '';
      this.send(
        'wette',
        formatChatbotMessage('wette_open', this.options.getSettings().command_templates, {
          sides: sideList,
          command: this.trigger('wette'),
          range: sideRange,
          cutoff_note: cutoffNote,
        }),
      );
    });
  }

  private finish(winner: number, markClosed = true, refundReason?: string) {
    const round = this.round;
    if (!round) return;
    this.round = undefined;
    clearTimeout(round.timer);
    if (round.cutoffTimer) clearTimeout(round.cutoffTimer);
    if (markClosed || winner !== 0) {
      this.remember(this.closed, round.key);
    }
    let wins = 0;
    for (const [id, bet] of round.bets) {
      this.store.settleReward(bet.reservation, winner !== 0, this.now());
      if (bet.side === winner) {
        this.store.adjustPoints(id, bet.name, bet.amount * 2, this.now(), 'pk_win');
        wins++;
      }
    }
    if (round.bets.size) {
      const templates = this.options.getSettings().command_templates;
      this.send(
        'wette',
        winner
          ? formatChatbotMessage('wette_win', templates, {
              winner,
              winners: wins,
              total: round.bets.size,
            })
          : refundReason ?? formatChatbotMessage('wette_refund', templates),
      );
    }
  }

  gift(event: Pick<GiftAlertEvent, 'id' | 'coins' | 'is_test'>) {
    this.safe(() => {
      const cfg = this.options.getSettings();
      const r = cfg.restream;
      if (
        !this.active() ||
        !r.claim ||
        event.is_test ||
        !event.id ||
        this.gifts.has(event.id) ||
        !Number.isFinite(event.coins) ||
        event.coins < r.gift_coins
      )
        return;
      this.remember(this.gifts, event.id);
      if (this.rain) return;
      const ms = r.claim_seconds * 1000;
      this.rain = {
        users: new Map(),
        until: this.now() + ms,
        timer: setTimeout(
          () =>
            this.safe(() => {
              const rain = this.rain;
              this.rain = undefined;
              if (!rain || !this.active() || !this.options.getSettings().restream.claim) return;
              for (const [id, name] of rain.users)
                this.store.adjustPoints(id, name, r.claim_points, this.now(), 'coin_rain');
              this.send(
                'claim',
                formatChatbotMessage('claim_end', cfg.command_templates, {
                  participants: rain.users.size,
                  points: r.claim_points,
                  currency: cfg.currency_name,
                }),
              );
            }),
          ms,
        ).unref(),
      };
      this.send(
        'claim',
        formatChatbotMessage('claim_open', cfg.command_templates, {
          command: this.trigger('claim'),
          points: r.claim_points,
          currency: cfg.currency_name,
          seconds: r.claim_seconds,
        }),
      );
    });
  }

  handleMessage(msg: YouTubeInnerTubeMessage): boolean {
    const cfg = this.options.getSettings();
    const text = msg.text.trim();
    if (!this.active() || !text.startsWith(cfg.command_prefix)) return false;
    const [token, side, amount, ...extra] = text
      .slice(cfg.command_prefix.length)
      .trim()
      .split(/\s+/);
    const id = resolveBuiltInCommand(token, cfg.command_aliases);
    if (!id || !(id in cfg.restream) || !cfg.restream[id as keyof typeof cfg.restream])
      return false;
    const now = this.now();
    const user = msg.channelId;
    if (id === 'claim') {
      if (this.rain && now < this.rain.until) this.rain.users.set(user, msg.displayName);
      return true;
    }
    const key = id + ':' + user;
    if ((this.cooldown.get(key) ?? 0) > now) return true;
    this.cooldown.set(key, now + cfg.user_cooldown_seconds * 1000);
    if (this.cooldown.size > 5000) this.cooldown.delete(this.cooldown.keys().next().value!);
    this.safe(() => {
      if (id === 'wette') {
        const round = this.round;
        const sideNum = Number(side);
        const n = Number(amount);
        const cutoffMinutes = cfg.restream.bet_cutoff_minutes;
        const cutoffMs = cutoffMinutes > 0 ? Math.round(cutoffMinutes * 60_000) : 0;
        const graceMs = cutoffMs > 0 ? this.betGraceMs() : 0;
        let result: string | undefined;
        let preformatted = false;
        if (!round || now >= round.deadline || now - round.updated > 60000)
          result = 'Keine offene PK-Wette.';
        else if (round.bets.has(user)) return;
        else if (cutoffMs > 0 && now - round.started >= cutoffMs + graceMs)
          result = `PK-Wettannahme geschlossen (nur bis ${formatMinutes(cutoffMinutes)} Min. im Match).`;
        else if (
          !/^[1-4]$/.test(side ?? '') ||
          sideNum < 1 ||
          sideNum > round.sides.length ||
          !/^\d+$/.test(amount ?? '') ||
          extra.length ||
          n < 1 ||
          n > cfg.restream.max_bet
        ) {
          const sideRange = round.sides.length === 2 ? '<1|2>' : `<1–${round.sides.length}>`;
          result = `${this.trigger('wette')} ${sideRange} <1–${formatChatbotPoints(cfg.restream.max_bet)}>`;
        } else if (this.store.getPoints(user) < n) result = 'Zu wenig Guthaben.';
        else {
          const reservation = this.store.reserveReward(
            [{ channelId: user, displayName: msg.displayName, amount: n }],
            'pk_bet',
            now,
          );
          round.bets.set(user, {
            reservation,
            side: sideNum,
            amount: n,
            name: msg.displayName,
          });
          preformatted = true;
          result = formatChatbotMessage('wette_placed', cfg.command_templates, {
            user: formatMention(msg.displayName),
            amount: n,
            currency: cfg.currency_name,
            side: side ?? sideNum,
          });
        }
        this.send(
          id,
          preformatted ? result : `${formatMention(msg.displayName)} ${result}`,
          'info',
          msg.displayName,
        );
        return;
      }
      const templates = cfg.command_templates;
      let response: string;
      switch (id) {
        case 'streamer':
          response = formatChatbotMessage('streamer', templates, {
            label: this.options.playback?.().current?.label ?? 'Keine Quelle',
          });
          break;
        case 'next':
          response = formatChatbotMessage('next', templates, {
            label: this.options.playback?.().next?.label ?? 'Kein Eintrag',
          });
          break;
        case 'queue': {
          const q = this.options.queue?.();
          response = formatChatbotMessage('queue', templates, {
            list:
              q?.entries
                .slice(q.index ?? 0, (q.index ?? 0) + 5)
                .map((e) => e.label)
                .join(' → ') || 'leer',
          });
          break;
        }
        case 'uptime': {
          const seconds = Math.floor(this.options.relayStatus?.().uptime_seconds ?? 0);
          response = formatChatbotMessage('uptime', templates, {
            hours: Math.floor(seconds / 3600),
            minutes: Math.floor(seconds / 60) % 60,
            seconds: seconds % 60,
          });
          break;
        }
        case 'zuschauer':
          response = formatChatbotMessage('zuschauer', templates, {
            viewers: this.options.relayStatus?.().chat.viewers ?? 'unbekannt',
          });
          break;
        default:
          return;
      }
      this.send(id, response, 'info', msg.displayName);
    });
    return true;
  }
}
