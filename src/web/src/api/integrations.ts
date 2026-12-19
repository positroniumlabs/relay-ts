import type {
  EarningsHistoryPoint,
  EarningsPeriod,
  EarningsSnapshot,
} from './types.js';
import { request } from './http.js';

export const earnings = {
  get: () => request<EarningsSnapshot | null>('/api/earnings'),
  history: (period: EarningsPeriod, limit = 240) =>
    request<{ period: EarningsPeriod; points: EarningsHistoryPoint[] }>(
      `/api/earnings/history?period=${encodeURIComponent(period)}&limit=${limit}`,
    ),
  setPeriod: (period: EarningsPeriod) =>
    request<{ ok: true; earnings: EarningsSnapshot | null }>('/api/earnings/period', {
      method: 'POST',
      body: { period },
    }),
  refresh: () =>
    request<{ ok: true; earnings: EarningsSnapshot | null }>('/api/earnings/refresh', {
      method: 'POST',
    }),
};

