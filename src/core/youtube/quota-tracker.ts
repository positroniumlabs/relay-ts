import { YouTubeApiError } from './client.js';
import { ptDateKey, type YouTubeQuotaStatus } from './service-types.js';

export interface YouTubeQuotaTrackerOptions {
  now: () => number;
  dailyCreditLimit: () => number;
}

/**
 * Tracks daily YouTube Data API quota usage (resetting on Pacific Time date boundaries).
 */
export class YouTubeQuotaTracker {
  private quotaDatePt: string;
  private quotaUsedToday = 0;
  private autoUpdateCreditsUsedToday = 0;
  private quotaExhausted = false;

  constructor(private readonly options: YouTubeQuotaTrackerOptions) {
    this.quotaDatePt = ptDateKey(options.now());
  }

  private ensureQuotaDate(): void {
    const today = ptDateKey(this.options.now());
    if (today !== this.quotaDatePt) {
      this.quotaDatePt = today;
      this.quotaUsedToday = 0;
      this.autoUpdateCreditsUsedToday = 0;
      this.quotaExhausted = false;
    }
  }

  recordQuota(totalUnits: number, autoUpdateUnits = 0): void {
    this.ensureQuotaDate();
    this.quotaUsedToday += totalUnits;
    this.autoUpdateCreditsUsedToday += autoUpdateUnits;
  }

  markQuotaIfExhausted(error: unknown): void {
    if (error instanceof YouTubeApiError && error.reason === 'quota_exceeded') {
      this.ensureQuotaDate();
      this.quotaExhausted = true;
    }
  }

  canSpendAutoCredits(cost: number, dailyLimit: number): boolean {
    this.ensureQuotaDate();
    if (this.quotaExhausted) return false;
    if (dailyLimit <= 0) return true;
    return this.autoUpdateCreditsUsedToday + cost <= dailyLimit;
  }

  status(): YouTubeQuotaStatus {
    this.ensureQuotaDate();
    return {
      used_today: this.quotaUsedToday,
      auto_update_used_today: this.autoUpdateCreditsUsedToday,
      auto_update_daily_limit: this.options.dailyCreditLimit(),
      daily_quota_limit: 10_000,
      exhausted: this.quotaExhausted,
      reset_date_pt: this.quotaDatePt,
    };
  }
}
