import { spawn } from 'node:child_process';
import { extname } from 'node:path';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { ValidationError } from '../../utils/errors.js';
import { runCommand } from '../../utils/process.js';
import { MAX_OVERLAY_ANIMATION_FRAMES, OVERLAY_MEDIA_EXTENSIONS } from './media-types.js';

export interface InspectedOverlayMedia {
  extension: string;
  mime: string;
  width: number;
  height: number;
  animated: boolean;
  frameCount: number;
  defaultDurationMs: number;
}

export interface DecodedOverlayFrame {
  canvas: Canvas;
  delayMs: number;
}

export interface DecodedOverlayAnimation {
  width: number;
  height: number;
  frames: DecodedOverlayFrame[];
  totalDurationMs: number;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

function startsWith(buffer: Buffer, bytes: number[]): boolean {
  return buffer.length >= bytes.length && bytes.every((byte, idx) => buffer[idx] === byte);
}

function isSvg(buffer: Buffer): boolean {
  const start = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return start.startsWith('<svg') || (start.startsWith('<?xml') && start.includes('<svg'));
}

function isAnimatedWebp(buffer: Buffer): boolean {
  // RIFF....WEBP followed by VP8X with animation flag (bit 1 of flags byte) or ANIM chunk
  if (buffer.length < 21) return false;
  return buffer.includes(Buffer.from('ANIM')) || buffer.includes(Buffer.from('ANMF'));
}

function countGifFramesAndDuration(buffer: Buffer): { frames: number; durationMs: number } {
  // Fast GIF87a/89a block scanner for frame count + Graphic Control Extension delays.
  if (buffer.length < 13) return { frames: 1, durationMs: 4000 };
  let offset = 6; // skip header
  const packed = buffer[10] ?? 0;
  offset += 7; // logical screen descriptor
  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    offset += gctSize;
  }

  let frames = 0;
  let totalMs = 0;
  let pendingDelayMs = 100;

  while (offset < buffer.length) {
    const intro = buffer[offset++];
    if (intro === 0x3b) break; // trailer
    if (intro === 0x21) {
      // extension
      const label = buffer[offset++];
      if (label === 0xf9 && offset + 5 <= buffer.length) {
        const blockSize = buffer[offset]!;
        if (blockSize === 4) {
          const delayCs = buffer.readUInt16LE(offset + 2);
          pendingDelayMs = delayCs <= 1 ? 100 : delayCs * 10;
        }
      }
      while (offset < buffer.length) {
        const subLen = buffer[offset++]!;
        if (subLen === 0) break;
        offset += subLen;
      }
    } else if (intro === 0x2c) {
      // image descriptor
      if (offset + 9 > buffer.length) break;
      const imgPacked = buffer[offset + 8]!;
      offset += 9;
      if ((imgPacked & 0x80) !== 0) {
        offset += 3 * (1 << ((imgPacked & 0x07) + 1));
      }
      offset += 1; // LZW min code size
      while (offset < buffer.length) {
        const subLen = buffer[offset++]!;
        if (subLen === 0) break;
        offset += subLen;
      }
      frames += 1;
      totalMs += pendingDelayMs;
      pendingDelayMs = 100;
      if (frames >= MAX_OVERLAY_ANIMATION_FRAMES) break;
    } else {
      break;
    }
  }
  return {
    frames: Math.max(1, frames),
    durationMs: frames > 1 ? Math.max(500, totalMs) : 4000,
  };
}

export function validateOverlayMediaMagic(buffer: Buffer, filename: string): {
  extension: string;
  mime: string;
} {
  const extension = extname(filename).toLowerCase();
  if (!OVERLAY_MEDIA_EXTENSIONS.includes(extension as (typeof OVERLAY_MEDIA_EXTENSIONS)[number])) {
    throw new ValidationError(`Dateityp ${extension || '(ohne Endung)'} wird nicht unterstützt`);
  }
  const mime = MIME_BY_EXT[extension]!;
  if (extension === '.png' && !startsWith(buffer, [0x89, 0x50, 0x4e, 0x47])) {
    throw new ValidationError('Die Datei ist kein gültiges PNG');
  }
  if ((extension === '.jpg' || extension === '.jpeg') && !startsWith(buffer, [0xff, 0xd8, 0xff])) {
    throw new ValidationError('Die Datei ist kein gültiges JPEG');
  }
  if (extension === '.gif' && !startsWith(buffer, [0x47, 0x49, 0x46, 0x38])) {
    throw new ValidationError('Die Datei ist kein gültiges GIF');
  }
  if (
    extension === '.webp' &&
    (!startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) ||
      buffer.subarray(8, 12).toString('ascii') !== 'WEBP')
  ) {
    throw new ValidationError('Die Datei ist kein gültiges WebP');
  }
  if (extension === '.svg' && !isSvg(buffer)) {
    throw new ValidationError('Die Datei ist kein gültiges SVG');
  }
  return { extension, mime };
}

export async function inspectOverlayMediaBuffer(
  buffer: Buffer,
  filename: string,
): Promise<InspectedOverlayMedia> {
  const { extension, mime } = validateOverlayMediaMagic(buffer, filename);

  let width = 320;
  let height = 320;
  try {
    const img = await loadImage(buffer);
    if (img.width > 0 && img.height > 0) {
      width = img.width;
      height = img.height;
    }
  } catch {
    if (extension === '.svg') {
      throw new ValidationError('SVG konnte nicht gerastert werden');
    }
    throw new ValidationError('Bilddatei konnte nicht gelesen werden');
  }

  if (extension === '.gif') {
    const gifInfo = countGifFramesAndDuration(buffer);
    return {
      extension,
      mime,
      width,
      height,
      animated: gifInfo.frames > 1,
      frameCount: gifInfo.frames,
      defaultDurationMs: gifInfo.frames > 1 ? Math.max(2000, gifInfo.durationMs) : 4000,
    };
  }

  if (extension === '.webp' && isAnimatedWebp(buffer)) {
    return {
      extension,
      mime,
      width,
      height,
      animated: true,
      frameCount: 24,
      defaultDurationMs: 4000,
    };
  }

  return {
    extension,
    mime,
    width,
    height,
    animated: false,
    frameCount: 1,
    defaultDurationMs: 4000,
  };
}

const MAX_ANIMATION_CACHE_BYTES = 96 * 1024 * 1024;

/**
 * Decodes static or animated overlay media into pre-scaled Skia canvases so
 * the live render loop can composite frames with zero per-tick decoding cost.
 */
export async function decodeOverlayMediaFrames(options: {
  filePath: string;
  extension: string;
  animated: boolean;
  targetWidth: number;
  sourceWidth: number;
  sourceHeight: number;
  frameCount?: number;
  ffmpegBin: string;
  ffprobeBin?: string;
}): Promise<DecodedOverlayAnimation> {
  const targetWidth = Math.max(24, Math.round(options.targetWidth));
  const aspect = options.sourceHeight > 0 ? options.sourceHeight / options.sourceWidth : 1;
  const targetHeight = Math.max(24, Math.round(targetWidth * aspect));

  if (!options.animated) {
    const img = await loadImage(options.filePath);
    const canvas = createCanvas(targetWidth, targetHeight);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    return {
      width: targetWidth,
      height: targetHeight,
      frames: [{ canvas, delayMs: 1000 }],
      totalDurationMs: 1000,
    };
  }

  // Probe average frame rate / duration via ffprobe if available, fallback 15 fps.
  let frameDelayMs = 66;
  if (options.ffprobeBin) {
    try {
      const probe = await runCommand(
        options.ffprobeBin,
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=avg_frame_rate,r_frame_rate',
          '-of',
          'json',
          options.filePath,
        ],
        { timeoutMs: 4000 },
      );
      if (probe.code === 0) {
        const parsed = JSON.parse(probe.stdout) as {
          streams?: Array<{ avg_frame_rate?: string; r_frame_rate?: string }>;
        };
        const rateStr = parsed.streams?.[0]?.avg_frame_rate || parsed.streams?.[0]?.r_frame_rate;
        if (rateStr && rateStr.includes('/')) {
          const [num, den] = rateStr.split('/').map(Number);
          if (num && den && num > 0 && den > 0) {
            const fps = Math.min(30, Math.max(2, num / den));
            frameDelayMs = Math.round(1000 / fps);
          }
        }
      }
    } catch {
      // keep default delay
    }
  }

  // Keep decoded animated frames bounded within MAX_ANIMATION_CACHE_BYTES so
  // large full-HD GIFs (e.g. 1920x1080x100) do not exhaust cgroup RAM.
  const estFrames = Math.max(
    2,
    Math.min(MAX_OVERLAY_ANIMATION_FRAMES, options.frameCount && options.frameCount > 1 ? options.frameCount : 60),
  );
  const maxWidthByBudget = Math.floor(
    Math.sqrt(MAX_ANIMATION_CACHE_BYTES / (4 * Math.max(0.1, aspect) * estFrames)),
  );
  const evenBudgetWidth = Math.max(160, Math.floor(maxWidthByBudget / 2) * 2);
  const decodeWidth = Math.max(24, Math.min(targetWidth, evenBudgetWidth));
  const decodeHeight = Math.max(24, Math.round((decodeWidth * aspect) / 2) * 2);

  const frameBytes = decodeWidth * decodeHeight * 4;
  const scratchCanvas = createCanvas(decodeWidth, decodeHeight);
  const scratchCtx = scratchCanvas.getContext('2d');
  const reusableImgData = scratchCtx.createImageData(decodeWidth, decodeHeight);
  const singleFrame = Buffer.allocUnsafe(frameBytes);
  const frames: DecodedOverlayFrame[] = [];
  let fill = 0;

  const pushCompletedFrame = (): void => {
    if (frames.length >= MAX_OVERLAY_ANIMATION_FRAMES) return;
    const canvas = createCanvas(decodeWidth, decodeHeight);
    const ctx = canvas.getContext('2d');
    reusableImgData.data.set(singleFrame);
    ctx.putImageData(reusableImgData, 0, 0);
    frames.push({ canvas, delayMs: frameDelayMs });
  };

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      options.ffmpegBin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        options.filePath,
        '-vf',
        `scale=${decodeWidth}:${decodeHeight}:flags=lanczos,format=rgba`,
        '-frames:v',
        String(MAX_OVERLAY_ANIMATION_FRAMES),
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let errText = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      let offset = 0;
      while (offset < chunk.length && frames.length < MAX_OVERLAY_ANIMATION_FRAMES) {
        const needed = frameBytes - fill;
        const take = Math.min(needed, chunk.length - offset);
        chunk.copy(singleFrame, fill, offset, offset + take);
        fill += take;
        offset += take;
        if (fill === frameBytes) {
          pushCompletedFrame();
          fill = 0;
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      errText += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && frames.length > 0) {
        resolve();
      } else {
        reject(new Error(errText || `ffmpeg exited with code ${code ?? 'null'}`));
      }
    });
  });

  return {
    width: targetWidth,
    height: targetHeight,
    frames,
    totalDurationMs: frames.length * frameDelayMs,
  };
}
