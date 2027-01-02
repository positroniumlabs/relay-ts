import { normalizeHandle } from '../../utils/format.js';
import { z } from 'zod';
import type { StreamerConfig } from '../config/schema.js';

export const TimestampEntrySchema = z.object({
  at: z.number().finite(),
  id: z.string(),
  label: z.string(),
});
export type TimestampEntry = z.infer<typeof TimestampEntrySchema>;

export function timestampEntry(
  streamer: Pick<StreamerConfig, 'id' | 'name' | 'tiktok'>,
  at: number,
): TimestampEntry {
  const handle = normalizeHandle(streamer.tiktok);
  const name = streamer.name.trim();
  const label =
    name && handle && name !== '@' + handle ? name + ' (@' + handle + ')' : name || '@' + handle;
  return { at, id: streamer.id, label: label.replace(/[<>\s]+/gu, ' ').trim() };
}

function clock(seconds: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
}

/** Store wall times so a later authoritative actualStartTime can correct the entire list. */
export function timestampLines(entries: readonly TimestampEntry[], start: number): string[] {
  if (!entries.length || !Number.isFinite(start)) return [];
  const lines = ['00:00 Streamstart'];
  let seconds = 0;
  for (const entry of entries) {
    seconds = Math.max(seconds, Math.floor((entry.at - start) / 1000));
    const line = clock(seconds) + ' ' + entry.label;
    // Only the last source visible at the live transition belongs at zero.
    if (entry.at <= start) lines[0] = line;
    else if (!seconds && lines.length === 1 && lines[0] === '00:00 Streamstart') lines[0] = line;
    else lines.push(line);
  }
  return lines;
}
