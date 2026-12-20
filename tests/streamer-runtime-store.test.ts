import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { StreamerRuntimeStore } from '../src/core/store/streamer-runtime-store.js';

const logger = pino({ level: 'silent' });
let tempDir: string | null = null;

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe('StreamerRuntimeStore', () => {
  it('records daily live seconds, persists across reloads, sums 7-day window and prunes old days', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'relay-runtime-'));
    const path = join(tempDir, 'streamer-stats.json');
    const now = new Date('2026-12-20T12:00:00.000Z');
    const threeDaysAgo = new Date('2026-12-17T10:00:00.000Z');
    const tenDaysAgo = new Date('2026-12-10T10:00:00.000Z');
    const fortyDaysAgo = new Date('2026-11-10T10:00:00.000Z');

    const store = new StreamerRuntimeStore(path, logger);
    store.recordSeconds('alpha', 120.4, now);
    store.recordSeconds('alpha', 60.6, threeDaysAgo);
    store.recordSeconds('alpha', 300, tenDaysAgo);
    store.recordSeconds('beta', 90, fortyDaysAgo);
    store.recordSeconds('beta', 45, now);
    store.flush();

    const reloaded = new StreamerRuntimeStore(path, logger);
    expect(reloaded.getSeconds('alpha', 7, now)).toBe(181);
    expect(reloaded.getSeconds('alpha', 14, now)).toBe(481);
    expect(reloaded.getSeconds('beta', 7, now)).toBe(45);
    expect(reloaded.getSeconds('beta', 30, now)).toBe(45);

    const totals = reloaded.getAllTotals(7, now);
    expect(totals.get('alpha')).toBe(181);
    expect(totals.get('beta')).toBe(45);
  });
});
