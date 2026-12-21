import { getBuiltInCommandName, resolveBuiltInCommand } from '../../shared/chatbot-commands.js';
import type { MatchSnapshot } from '../earnings/match.js';
import type { GiftAlertEvent } from '../earnings/gift-feed.js';
import type { ChatBotServiceOptions } from './service.js';
import type { ChatbotPointsStore } from './points-store.js';
import type { OutboundReply } from './games.js';
import { formatMention, type YouTubeInnerTubeMessage } from './types.js';

type Bet = { reservation: number; side: number; amount: number; name: string };
type Round = {
  key: string;
  opponent: string;
  self: string;
  deadline: number;
  updated: number;
  bets: Map<string, Bet>;
  timer: NodeJS.Timeout;
};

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
          this.send('streamer', 'Jetzt live: ' + state.current.label, 'info');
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
      const opponent = m.opponents[0];
      const supportsBetting = m.mode === '1v1' || m.mode === '2v2';
      if (this.round && this.round.key !== key) this.finish(0, false);
      if (
        !m.battle_id ||
        !m.streamer_id ||
        !m.self?.username ||
        !opponent?.username ||
        m.self.username.trim().toLowerCase() === opponent.username.trim().toLowerCase() ||
        m.opponents.length !== 1 ||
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
        if (round.self.toLowerCase() !== m.self.username.toLowerCase()) {
          return this.finish(0, false);
        }
        if (round.opponent.toLowerCase() !== opponent.username.toLowerCase()) {
          if (round.opponent === 'opponent' && opponent.username !== 'opponent') {
            round.opponent = opponent.username;
          } else {
            return this.finish(0, false);
          }
        }
        round.updated = Math.max(round.updated, effectiveUpdated);
        if (m.status === 'finished' || m.status === 'punish') {
          // Both providers may synthesize zero when a final score is missing.
          if (!m.self.score || !opponent.score) return this.finish(0, true);
          const diff = m.self.score - opponent.score;
          return this.finish(
            m.outcome === 'won' && diff > 0 ? 1 : m.outcome === 'lost' && diff < 0 ? 2 : 0,
            true,
          );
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
      if (m.status !== 'active' || !m.active) {
        this.remember(this.closed, key);
        return;
      }
      let deadline = m.ends_at
        ? Date.parse(m.ends_at)
        : m.started_at && m.duration_seconds
          ? Date.parse(m.started_at) + m.duration_seconds * 1000
          : now + 300000;
      if (!Number.isFinite(deadline) || deadline > now + 3600000) return;
      if (deadline <= now) deadline = now + 120_000;
      this.round = {
        key,
        deadline,
        self: m.self.username,
        opponent: opponent.username,
        updated: effectiveUpdated,
        bets: new Map(),
        timer: setTimeout(() => this.finish(0, true), deadline - now + 30000).unref(),
      };
      const fmtHandle = (raw: string) => {
        const clean = raw.trim().replace(/^@+/, '');
        return clean ? `@${clean}` : raw;
      };
      this.send(
        'wette',
        `PK: 1 = ${fmtHandle(m.self.username)}, 2 = ${fmtHandle(opponent.username)}. ${this.trigger('wette')} <1|2> <Einsatz> · Gewinn 2×`,
      );
    });
  }

  private finish(winner: number, markClosed = true) {
    const round = this.round;
    if (!round) return;
    this.round = undefined;
    clearTimeout(round.timer);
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
    if (round.bets.size)
      this.send(
        'wette',
        winner
          ? `PK: Seite ${winner} gewinnt! ${wins} von ${round.bets.size} erhalten den doppelten Einsatz.`
          : 'PK ohne eindeutiges Ergebnis. Alle Einsätze wurden erstattet.',
      );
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
                `Coin-Regen beendet! ${rain.users.size} Teilnehmer erhalten je ${r.claim_points} ${cfg.currency_name}.`,
              );
            }),
          ms,
        ).unref(),
      };
      this.send(
        'claim',
        `Coin-Regen! Jetzt ${this.trigger('claim')} für ${r.claim_points} ${cfg.currency_name} · ${r.claim_seconds} s`,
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
        const n = Number(amount);
        let result: string;
        if (!round || now >= round.deadline || now - round.updated > 60000)
          result = 'Keine offene PK-Wette.';
        else if (round.bets.has(user)) return;
        else if (
          !/^[12]$/.test(side ?? '') ||
          !/^\d+$/.test(amount ?? '') ||
          extra.length ||
          n < 1 ||
          n > cfg.restream.max_bet
        )
          result = `${this.trigger('wette')} <1|2> <1–${cfg.restream.max_bet}>`;
        else if (this.store.getPoints(user) < n) result = 'Zu wenig Guthaben.';
        else {
          const reservation = this.store.reserveReward(
            [{ channelId: user, displayName: msg.displayName, amount: n }],
            'pk_bet',
            now,
          );
          round.bets.set(user, {
            reservation,
            side: Number(side),
            amount: n,
            name: msg.displayName,
          });
          result = `${n} ${cfg.currency_name} auf Seite ${side} gesetzt.`;
        }
        this.send(id, formatMention(msg.displayName) + ' ' + result, 'info', msg.displayName);
        return;
      }
      let response: string;
      switch (id) {
        case 'streamer':
          response = 'Aktuell: ' + (this.options.playback?.().current?.label ?? 'Keine Quelle');
          break;
        case 'next':
          response = 'Als Nächstes: ' + (this.options.playback?.().next?.label ?? 'Kein Eintrag');
          break;
        case 'queue': {
          const q = this.options.queue?.();
          response =
            'Regie-Queue: ' +
            (q?.entries
              .slice(q.index ?? 0, (q.index ?? 0) + 5)
              .map((e) => e.label)
              .join(' → ') || 'leer');
          break;
        }
        case 'uptime': {
          const seconds = Math.floor(this.options.relayStatus?.().uptime_seconds ?? 0);
          response = `Streamdauer: ${Math.floor(seconds / 3600)} h ${Math.floor(seconds / 60) % 60} min ${seconds % 60} s`;
          break;
        }
        case 'zuschauer':
          response =
            'TikTok-Zuschauer: ' + (this.options.relayStatus?.().chat.viewers ?? 'unbekannt');
          break;
        default:
          return;
      }
      this.send(id, response, 'info', msg.displayName);
    });
    return true;
  }
}
