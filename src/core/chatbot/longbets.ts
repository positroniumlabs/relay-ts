import { formatChatbotPoints } from '../../shared/chatbot-points.js';
import { formatChatbotMessage, type ChatbotMessageTemplates } from '../../shared/chatbot-templates.js';
import { longBetAction, type LongBet, type LongBetAction } from '../../shared/longbets.js';
import { parseBetAmount } from './games.js';

interface Stake {
  channel: string;
  amount: number;
  option: number;
}
interface StoredBet extends LongBet {
  stakes: Stake[];
  endedAt?: number;
}
export class BetError extends Error {}

export function active(b: LongBet) {
  return b.status === 'open' || b.status === 'locked';
}

export class LongBetBook {
  private bets: StoredBet[] = [];
  constructor(
    private readonly ledger: {
      balance: (channel: string) => number;
      post: (channel: string, delta: number, reason: string, now: number) => void;
      changed: () => void;
      templates?: () => ChatbotMessageTemplates | undefined;
      currency?: () => string;
    },
  ) {}
  load(bets: StoredBet[]) {
    this.bets = bets;
  }
  snapshot() {
    return structuredClone(this.bets);
  }
  list(now: number): LongBet[] {
    return this.bets.map(({ stakes: _, endedAt: __, ...b }) => ({
      ...b,
      options: [...b.options],
      totals: [...b.totals],
      status:
        b.status === 'open' && b.closes_at !== undefined && b.closes_at <= now
          ? 'locked'
          : b.status,
    }));
  }
  mine(channel: string, now: number) {
    return this.list(now).flatMap((b, i) => {
      const stake = this.bets[i]!.stakes.find((s) => s.channel === channel);
      return stake
        ? [
            `#${b.id} ${b.options[stake.option - 1]} · ${formatChatbotPoints(stake.amount)} (${b.status === 'open' ? 'offen' : 'gesperrt'})`,
          ]
        : [];
    });
  }
  private find(id: number) {
    const b = this.bets.find((x) => x.id === id);
    if (!b || !active(b)) throw new BetError('Wette unbekannt oder bereits beendet.');
    return b;
  }
  place(id: number, option: number, raw: string, channel: string, now: number, currency: string) {
    return this.placeDetailed(id, option, raw, channel, now, currency).receipt;
  }
  placeDetailed(
    id: number,
    option: number,
    raw: string,
    channel: string,
    now: number,
    currency: string,
  ) {
    const b = this.find(id);
    if (b.status !== 'open' || (b.closes_at !== undefined && now >= b.closes_at))
      throw new BetError('Annahme geschlossen.');
    if (!Number.isInteger(option) || !b.options[option - 1])
      throw new BetError('Ungültige Optionsnummer.');
    if (b.stakes.some((s) => s.channel === channel)) throw new BetError('Tipp bereits abgegeben.');
    const parsed = parseBetAmount(raw, this.ledger.balance(channel), b.min, b.max, currency);
    if (!parsed.ok) throw new BetError(parsed.reason);
    const { amount } = parsed;
    const optionLabel = b.options[option - 1]!;
    b.stakes.push({ channel, amount, option });
    b.pool += amount;
    b.participants++;
    b.totals[option - 1] = b.totals[option - 1]! + amount;
    this.ledger.post(channel, -amount, `Langwette #${id} Einsatz`, now);
    this.ledger.changed();
    return {
      id,
      amount,
      option: optionLabel,
      receipt: `#${id} · ${formatChatbotPoints(amount)} ${currency} auf ${optionLabel}`,
    };
  }
  manage(input: LongBetAction, now: number, limit: number) {
    const parsed = longBetAction.safeParse(input);
    if (!parsed.success) throw new BetError('Frage, 2–6 Optionen und Einsatzgrenzen prüfen.');
    const a = parsed.data;
    if (a.action === 'create') {
      if (this.bets.filter(active).length >= limit)
        throw new BetError('Limit laufender Wetten erreicht.');
      if (a.min > a.max || new Set(a.options.map((s) => s.toLowerCase())).size !== a.options.length)
        throw new BetError('Einsatzgrenzen oder doppelte Optionen prüfen.');
      if (a.closes_at !== undefined && a.closes_at <= now)
        throw new BetError('Annahmeschluss muss in der Zukunft liegen.');
      const id = Math.max(0, ...this.bets.map((b) => b.id)) + 1;
      const { action: _, ...fields } = a;
      this.bets.unshift({
        ...fields,
        id,
        status: 'open',
        stakes: [],
        pool: 0,
        participants: 0,
        totals: a.options.map(() => 0),
      });
      this.ledger.changed();
      return formatChatbotMessage('wettadmin_created', this.ledger.templates?.(), {
        id,
        question: a.question,
        options: a.options.map((o, i) => `${i + 1} ${o}`).join(' / '),
      });
    }
    const b = this.find(a.id);
    if (a.action === 'lock') {
      b.status = 'locked';
      this.ledger.changed();
      return formatChatbotMessage('wettadmin_locked', this.ledger.templates?.(), { id: b.id });
    }
    const winner = a.action === 'resolve' ? a.option : undefined;
    if (winner !== undefined && !b.options[winner - 1])
      throw new BetError('Ungültige Gewinnoption.');
    const winningPool = winner ? b.totals[winner - 1]! : 0;
    const refund = !winningPool || winningPool === b.pool;
    // Cumulative integer shares distribute every point in acceptance order.
    let cumulative = 0,
      paid = 0,
      count = 0;
    for (const stake of b.stakes) {
      if (!refund && stake.option !== winner) continue;
      cumulative += stake.amount;
      const target = refund
        ? cumulative
        : Number((BigInt(cumulative) * BigInt(b.pool)) / BigInt(winningPool));
      this.ledger.post(
        stake.channel,
        target - paid,
        `Langwette #${b.id} ${refund ? 'Erstattung' : 'Gewinn'}`,
        now,
      );
      paid = target;
      count++;
    }
    b.status = winner ? 'resolved' : 'cancelled';
    b.winner = winner;
    b.refunded = refund;
    b.stakes = [];
    // Keep the latest settlements even when an older question closes late.
    b.endedAt = now;
    const recent = new Set(
      this.bets
        .filter((x) => !active(x))
        .sort((x, y) => y.endedAt! - x.endedAt!)
        .slice(0, 20),
    );
    this.bets = this.bets.filter((x) => active(x) || recent.has(x));
    this.ledger.changed();
    const currency = this.ledger.currency?.() || 'Coins';
    if (!refund && winner) {
      return formatChatbotMessage('wettadmin_resolved', this.ledger.templates?.(), {
        id: b.id,
        option: b.options[winner - 1]!,
        paid,
        count,
        currency,
        currency_label: 'Punkte',
      });
    }
    return formatChatbotMessage('wettadmin_refunded', this.ledger.templates?.(), {
      id: b.id,
      status: winner ? `Gewonnen: ${b.options[winner - 1]}` : 'Abgebrochen',
      paid,
      count,
      currency,
      currency_label: 'Punkte',
    });
  }
}
