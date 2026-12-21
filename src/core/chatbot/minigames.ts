import { getBuiltInCommandName, resolveBuiltInCommand } from '../../shared/chatbot-commands.js';
import type { ChatBotServiceOptions } from './service.js';
import type { ChatbotPointsStore } from './points-store.js';
import type { OutboundReply } from './games.js';
import { formatMention, type YouTubeInnerTubeMessage } from './types.js';

type Round = { deadline: number; timer: NodeJS.Timeout };
type Player = { name: string; amount: number; reservation: number };
type Game = 'raid' | 'vote' | 'wort';

function scramble(word: string) {
  const chars = [...word];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  const result = chars.join('');
  return result === word ? word.slice(1) + word[0] : result;
}

export class ChatMinigames {
  private raid?: Round & { hp: number; max: number; damage: number; players: Map<string, Player> };
  private poll?: Round & {
    question: string;
    choices: string[];
    counts: number[];
    voters: Set<string>;
  };
  private puzzle?: Round & { word: string; mixed: string; prize: number };
  private interval?: NodeJS.Timeout;
  private readonly cooldown = new Map<string, number>();
  private readonly visible = new Set<Game>();

  constructor(
    private options: ChatBotServiceOptions,
    private store: ChatbotPointsStore,
    private emit: (reply: OutboundReply) => void,
    private now: () => number,
  ) {}

  private get settings() {
    return this.options.getSettings();
  }
  private command(id: Game) {
    return this.settings.command_prefix + getBuiltInCommandName(id, this.settings.command_aliases);
  }

  private safe(action: () => void) {
    try {
      action();
    } catch (err) {
      this.options.logger.warn({ err }, 'Chat minigame failed');
    }
  }

  private send(
    command: string,
    text: string,
    triggeredBy = 'RELAY',
    priority: OutboundReply['priority'] = 'heist_result',
  ) {
    this.safe(() => this.emit({ command, text, triggeredBy, priority }));
  }

  private round(seconds: number, finish: () => void): Round {
    return {
      deadline: this.now() + seconds * 1000,
      timer: setTimeout(() => this.safe(finish), seconds * 1000).unref(),
    };
  }

  private live(id: Game, round?: Round, text = '', progress?: number, opening = false) {
    const show = !!round && this.settings.output_mode !== 'chat';
    if (show) this.visible.add(id);
    if (show || this.visible.delete(id)) {
      this.safe(() =>
        this.options.emitOverlayToast?.({
          id: 'chatbot-' + id,
          command: id,
          triggeredBy: 'RELAY',
          priority: 'game',
          text,
          durationMs: 0,
          live: { deadlineMs: round?.deadline, progress },
          dismiss: !show,
        }),
      );
    }
    if (opening && round && this.settings.output_mode !== 'overlay') {
      this.safe(() =>
        this.emit({
          command: id,
          triggeredBy: 'RELAY',
          priority: 'heist_result',
          outputMode: 'chat',
          text: text + ' · ' + Math.ceil((round.deadline - this.now()) / 1000) + ' s',
        }),
      );
    }
  }

  reconcile(connected: boolean, stop = false) {
    const cfg = this.settings.minigames;
    clearInterval(this.interval);
    if (stop || !cfg.raid) this.finishRaid(true);
    else this.showRaid();
    if (stop || !cfg.vote) this.finishPoll(true);
    else this.showPoll();
    if (stop || !cfg.wort) this.finishPuzzle(undefined, true);
    else this.showPuzzle();
    if (stop) this.cooldown.clear();
    else if (connected && cfg.wort) {
      this.interval = setInterval(
        () => this.safe(() => this.startPuzzle()),
        cfg.word_minutes * 60000,
      ).unref();
    }
  }

  handleMessage(msg: YouTubeInnerTubeMessage): boolean {
    const cfg = this.settings;
    const text = msg.text.trim();
    if (!text.startsWith(cfg.command_prefix)) return false;
    const [token, arg, extra] = text.slice(cfg.command_prefix.length).trim().split(/\s+/);
    const id = resolveBuiltInCommand(token, cfg.command_aliases);
    if (id !== 'raid' && id !== 'vote' && id !== 'wort' && id !== 'daily' && id !== 'streak')
      return false;
    if (!cfg.minigames[id]) return false;
    if (extra && id !== 'raid') return true;
    const now = this.now();
    const user = msg.channelId;
    this.safe(() => {
      if (id === 'vote') {
        const poll = this.poll;
        if (!poll || now >= poll.deadline || !arg || !/^[123]$/.test(arg) || poll.voters.has(user))
          return;
        poll.voters.add(user);
        poll.counts[Number(arg) - 1]!++;
        this.showPoll();
      } else if (id === 'wort') {
        if (this.puzzle && now < this.puzzle.deadline && arg?.toLowerCase() === this.puzzle.word)
          this.finishPuzzle(msg);
      } else if (id === 'raid') {
        this.joinRaid(msg, extra ? '' : (arg ?? ''));
      } else {
        if (!this.canReply(id + user, now)) return;
        const { streak, points } = this.store.dailyBonus(
          user,
          msg.displayName,
          now,
          cfg.minigames.daily_points,
          cfg.minigames.streak_bonus,
          id === 'daily',
        );
        const award =
          id === 'streak'
            ? ''
            : points
              ? '+' + points + ' ' + cfg.currency_name + ' · '
              : 'Heute schon abgeholt · ';
        this.send(
          id,
          formatMention(msg.displayName) +
            ' ' +
            award +
            'Serie: ' +
            streak +
            (streak === 1 ? ' Tag' : ' Tage'),
          msg.displayName,
          'info',
        );
      }
    });
    return true;
  }

  private canReply(key: string, now: number) {
    if ((this.cooldown.get(key) ?? 0) > now) return false;
    this.cooldown.set(key, now + this.settings.user_cooldown_seconds * 1000);
    if (this.cooldown.size > 5000) this.cooldown.delete(this.cooldown.keys().next().value!);
    return true;
  }

  private joinRaid(msg: YouTubeInnerTubeMessage, arg: string) {
    const cfg = this.settings.minigames;
    const now = this.now();
    const amount = Number(arg);
    const { channelId, displayName } = msg;
    const max = this.raid?.max ?? cfg.raid_max;
    const hint = (reason: string, text: string) => {
      // Rate-limit repeated mistakes without blocking a corrected stake.
      if (!this.canReply('raid:' + reason + ':' + channelId, now)) return;
      const round = this.raid;
      const player = round?.players.get(channelId);
      this.emit({
        command: 'raid_hint',
        triggeredBy: displayName,
        priority: 'info',
        text: formatMention(displayName) + ' ' + text,
        isCurrent: () => this.raid === round && round?.players.get(channelId) === player,
      });
    };
    if (this.raid && now >= this.raid.deadline) return hint('ended', 'Der Raid ist beendet.');
    const previous = this.raid?.players.get(channelId);
    if (previous)
      return hint(
        'duplicate',
        `Du bist schon mit ${previous.amount} ${this.settings.currency_name} dabei.`,
      );
    if (!/^\d+$/.test(arg) || amount < 1 || amount > max) {
      return hint(
        'usage',
        `Bitte Einsatz angeben (1–${max}), z. B. ${this.command('raid')} ${Math.min(10, max)}.`,
      );
    }
    if (amount > this.store.getPoints(channelId)) {
      return hint('balance', `Zu wenig ${this.settings.currency_name} für diesen Einsatz.`);
    }
    const opening = !this.raid;
    const raid = (this.raid ??= {
      ...this.round(cfg.raid_seconds, () => this.finishRaid(false)),
      hp: cfg.raid_hp,
      max: cfg.raid_max,
      damage: 0,
      players: new Map<string, Player>(),
    });
    const reservation = this.store.reserveReward([{ channelId, displayName, amount }], 'raid', now);
    raid.players.set(channelId, { name: displayName, amount, reservation });
    raid.damage += amount;
    if (raid.damage >= raid.hp) {
      this.finishRaid(false, displayName);
      return;
    }
    this.showRaid(opening, displayName);
    if (!opening && this.settings.output_mode !== 'overlay') {
      this.safe(() =>
        this.emit({
          command: 'raid_join',
          triggeredBy: displayName,
          priority: 'game',
          outputMode: 'chat',
          text: `${formatMention(displayName)} beim Raid dabei mit ${amount} ${this.settings.currency_name}!`,
          isCurrent: () => this.raid === raid && this.now() < raid.deadline,
        }),
      );
    }
  }

  private showRaid(opening = false, name?: string) {
    const r = this.raid;
    if (!r) return;
    const joined = name ? ` · ${formatMention(name)} dabei` : '';
    this.live(
      'raid',
      r,
      `Boss: ${r.hp - r.damage}/${r.hp} HP · ${this.command('raid')} <Einsatz> (1–${r.max}) · ${r.players.size} im Raid${joined}`,
      1 - r.damage / r.hp,
      opening,
    );
  }

  private finishRaid(cancel: boolean, lastHit?: string) {
    const r = this.raid;
    if (!r) return;
    this.raid = undefined;
    clearTimeout(r.timer);
    const won = lastHit !== undefined;
    for (const [user, player] of r.players) {
      this.store.settleReward(player.reservation, !cancel, this.now());
      if (won && !cancel)
        this.store.adjustPoints(user, player.name, player.amount * 2, this.now(), 'raid_win');
    }
    this.live('raid');
    if (!cancel)
      this.send(
        'raid',
        'Raid · ' +
          r.players.size +
          ' dabei · ' +
          r.damage +
          ' Schaden · ' +
          (won
            ? `${formatMention(lastHit)} besiegt den Boss! Alle erhalten den doppelten Einsatz.`
            : 'Boss entkommen! Einsätze verloren.'),
      );
  }

  startPoll() {
    const cfg = this.settings.minigames;
    if (!cfg.vote || this.poll) return false;
    this.poll = {
      ...this.round(cfg.vote_seconds, () => this.finishPoll(false)),
      question: cfg.question,
      choices: [...cfg.choices],
      counts: [0, 0, 0],
      voters: new Set(),
    };
    this.showPoll(true);
    return true;
  }

  private showPoll(opening = false) {
    const p = this.poll;
    if (p)
      this.live(
        'vote',
        p,
        p.question +
          ' · ' +
          p.choices
            .map((choice, i) => i + 1 + ' ' + choice + ' (' + p.counts[i] + ')')
            .join(' · ') +
          ' · ' +
          this.command('vote') +
          ' 1|2|3',
        undefined,
        opening,
      );
  }

  private finishPoll(cancel: boolean) {
    const p = this.poll;
    if (!p) return;
    this.poll = undefined;
    clearTimeout(p.timer);
    this.live('vote');
    if (cancel) return;
    const winners = p.choices.filter((_, i) => p.counts[i] === Math.max(...p.counts));
    const result = !p.voters.size
      ? 'Keine Stimmen'
      : winners.length > 1
        ? 'Gleichstand'
        : 'Gewonnen: ' + winners[0];
    this.send(
      'vote',
      result + ' · ' + p.choices.map((choice, i) => choice + ': ' + p.counts[i]).join(' · '),
    );
  }

  private startPuzzle() {
    if (this.puzzle) return;
    const cfg = this.settings.minigames;
    const words = cfg.words.toLowerCase().split(/[\s,]+/);
    const word = words[Math.floor(Math.random() * words.length)]!;
    this.puzzle = {
      ...this.round(cfg.word_seconds, () => this.finishPuzzle()),
      word,
      mixed: scramble(word),
      prize: cfg.word_points,
    };
    this.showPuzzle(true);
  }

  private showPuzzle(opening = false) {
    const p = this.puzzle;
    if (p)
      this.live(
        'wort',
        p,
        'Buchstabensalat: ' +
          p.mixed +
          ' · ' +
          this.command('wort') +
          ' Lösung · ' +
          p.prize +
          ' ' +
          this.settings.currency_name,
        undefined,
        opening,
      );
  }

  private finishPuzzle(winner?: YouTubeInnerTubeMessage, cancel = false) {
    const p = this.puzzle;
    if (!p) return;
    this.puzzle = undefined;
    clearTimeout(p.timer);
    this.live('wort');
    if (cancel) return;
    if (winner)
      this.store.adjustPoints(winner.channelId, winner.displayName, p.prize, this.now(), 'wort');
    this.send(
      'wort',
      'Lösung: ' +
        p.word +
        ' · ' +
        (winner
          ? formatMention(winner.displayName) +
            ' gewinnt ' +
            p.prize +
            ' ' +
            this.settings.currency_name
          : 'Niemand hat das Wort erraten.'),
    );
  }
}
