export const DEFAULT_DELAY_MIB = 3072;
export const MIB = 1024 * 1024;

// Preserve the compositor's burst reserves for YUV420p and 48 kHz stereo s16le.
export function delayCapacity(width: number, height: number, fps: number, seconds: number) {
  const videoFrames = seconds > 0 ? Math.max(30, Math.ceil((seconds + 2) * fps)) : 0;
  const audioBytes = seconds > 0 ? Math.ceil((seconds + 5) * 48_000 * 4) : 0;
  const bytes = videoFrames * width * height * 1.5 + audioBytes;
  return { videoFrames, audioBytes, bytes, mib: Math.ceil(bytes / MIB) };
}

export function requiredDelayMiB(
  video: { resolution: string; fps: number },
  delay: { enabled: boolean; size: number },
): number {
  const [width, height] = video.resolution.split('x').map(Number);
  return delayCapacity(width!, height!, video.fps, delay.enabled ? delay.size : 0).mib;
}
