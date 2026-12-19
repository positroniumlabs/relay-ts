import type { QueueSnapshot, Streamer } from '../api/types.js';

export type PreviewTarget = { title: string; sub: string; tag: string } & (
  | { kind: 'queue'; queueIndex: number }
  | { kind: 'streamer'; streamer: Streamer }
  | { kind: 'empty' }
);

export function findStandby(streamers: readonly Streamer[]): Streamer | null {
  return streamers.find((s) => s.status.online && !s.status.active) ?? null;
}

/** Input streamers are already sorted by the dashboard's active/live priority. */
export function selectPreviewTarget(
  streamers: readonly Streamer[],
  queue: QueueSnapshot | null,
  selectedId: string | null,
): PreviewTarget {
  const selected = selectedId ? streamers.find((s) => s.id === selectedId) : undefined;
  const standby = findStandby(streamers);
  const index = queue?.playing && queue.index !== null ? queue.index + 1 : 0;
  const entry = queue?.entries[index];
  const offline =
    entry?.kind === 'streamer' &&
    streamers.find((s) => s.id === entry.channel)?.status.online === false;
  if (!selected && entry && !(offline && standby)) {
    return {
      kind: 'queue',
      title: entry.label,
      sub: `${entry.kind.toUpperCase()} · Cue #${index + 1}`,
      tag: `QUEUE #${index + 1}`,
      queueIndex: index,
    };
  }
  const streamer = selected ?? standby;
  if (streamer) {
    const readiness = selected ? (streamer.status.online ? 'LIVE READY' : 'OFFLINE') : 'LIVE';
    return {
      kind: 'streamer',
      title: streamer.name,
      sub: `@${streamer.tiktok.replace(/^@/, '')} · ${readiness}`,
      tag: `STANDBY · PRIO ${streamer.priority}`,
      streamer,
    };
  }
  return {
    kind: 'empty',
    title: 'Keine Preview gewählt',
    sub: 'Quelle links wählen oder Cue in Queue legen',
    tag: 'STANDBY',
  };
}
