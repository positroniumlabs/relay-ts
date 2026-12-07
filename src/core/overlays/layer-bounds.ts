export interface VideoRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VideoFrameLayerLike {
  kind: string;
  enabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  frame_follow_video?: boolean;
  frame_padding?: number;
  style?: {
    border_width?: number;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function rectsOverlap(a: VideoRect, b: VideoRect, gap = 0): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w > b.x - gap &&
    a.y < b.y + b.h + gap &&
    a.y + a.h > b.y - gap
  );
}

/**
 * Computes all active video + video-frame rectangles in canvas pixels that
 * `avoid_video` layers must stay clear of.
 */
export function computeForbiddenVideoRects(
  canvasW: number,
  canvasH: number,
  videoRect: VideoRect | null | undefined,
  layers: readonly VideoFrameLayerLike[] = [],
): VideoRect[] {
  const forbidden: VideoRect[] = [];
  const enabledFrames = layers.filter((l) => l.enabled && l.kind === 'video_frame');

  if (videoRect && videoRect.w > 0 && videoRect.h > 0) {
    let maxPad = 0;
    for (const frame of enabledFrames) {
      if (frame.frame_follow_video === false) continue;
      const bw = Math.max(0, Math.ceil((frame.style?.border_width ?? 4) / 2));
      const fp = Math.max(0, frame.frame_padding ?? 0);
      maxPad = Math.max(maxPad, fp + bw);
    }
    const left = Math.max(0, Math.round(videoRect.x - maxPad));
    const top = Math.max(0, Math.round(videoRect.y - maxPad));
    const right = Math.min(canvasW, Math.round(videoRect.x + videoRect.w + maxPad));
    const bottom = Math.min(canvasH, Math.round(videoRect.y + videoRect.h + maxPad));
    if (right > left && bottom > top) {
      forbidden.push({ x: left, y: top, w: right - left, h: bottom - top });
    }
  }

  for (const frame of enabledFrames) {
    if (frame.frame_follow_video !== false && videoRect && videoRect.w > 0 && videoRect.h > 0) {
      continue;
    }
    const bw = Math.max(0, Math.ceil((frame.style?.border_width ?? 4) / 2));
    const fx = Math.round((canvasW * frame.x) / 100);
    const fy = Math.round((canvasH * frame.y) / 100);
    const fw = Math.max(20, Math.round((canvasW * frame.width) / 100));
    const fh = Math.max(16, Math.round((canvasH * frame.height) / 100));
    const left = Math.max(0, fx - bw);
    const top = Math.max(0, fy - bw);
    const right = Math.min(canvasW, fx + fw + bw);
    const bottom = Math.min(canvasH, fy + fh + bw);
    if (right > left && bottom > top) {
      forbidden.push({ x: left, y: top, w: right - left, h: bottom - top });
    }
  }

  return forbidden;
}

/**
 * Resolves a non-overlapping placement outside `forbidden` rects (video + frames)
 * using minimum displacement while keeping the box cleanly inside the canvas.
 */
export function resolveAvoidVideoBounds(
  desired: VideoRect,
  canvasW: number,
  canvasH: number,
  forbidden: readonly VideoRect[],
  gap = 6,
): VideoRect {
  const clampedDesired: VideoRect = {
    x: clamp(Math.round(desired.x), 0, Math.max(0, canvasW - Math.round(desired.w))),
    y: clamp(Math.round(desired.y), 0, Math.max(0, canvasH - Math.round(desired.h))),
    w: Math.max(20, Math.min(canvasW, Math.round(desired.w))),
    h: Math.max(16, Math.min(canvasH, Math.round(desired.h))),
  };

  if (forbidden.length === 0) return clampedDesired;
  const intersecting = forbidden.filter((f) => rectsOverlap(clampedDesired, f, gap));
  if (intersecting.length === 0) return clampedDesired;

  const desCx = clampedDesired.x + clampedDesired.w / 2;
  const desCy = clampedDesired.y + clampedDesired.h / 2;
  const minW = Math.min(clampedDesired.w, 36);
  const minH = Math.min(clampedDesired.h, 28);

  const margins = gap > 0 ? [gap, 0] : [0];
  for (const margin of margins) {
    const candidates: VideoRect[] = [];
    for (const f of intersecting) {
      // Left of forbidden rect
      const leftSpace = f.x - margin;
      if (leftSpace >= minW) {
        const w = Math.min(clampedDesired.w, leftSpace);
        candidates.push({
          x: Math.max(0, Math.round(leftSpace - w)),
          y: clampedDesired.y,
          w: Math.round(w),
          h: clampedDesired.h,
        });
      }

      // Right of forbidden rect
      const rightStart = f.x + f.w + margin;
      const rightSpace = canvasW - rightStart;
      if (rightSpace >= minW) {
        const w = Math.min(clampedDesired.w, rightSpace);
        candidates.push({
          x: Math.round(rightStart),
          y: clampedDesired.y,
          w: Math.round(w),
          h: clampedDesired.h,
        });
      }

      // Above forbidden rect
      const topSpace = f.y - margin;
      if (topSpace >= minH) {
        const h = Math.min(clampedDesired.h, topSpace);
        candidates.push({
          x: clampedDesired.x,
          y: Math.max(0, Math.round(topSpace - h)),
          w: clampedDesired.w,
          h: Math.round(h),
        });
      }

      // Below forbidden rect
      const bottomStart = f.y + f.h + margin;
      const bottomSpace = canvasH - bottomStart;
      if (bottomSpace >= minH) {
        const h = Math.min(clampedDesired.h, bottomSpace);
        candidates.push({
          x: clampedDesired.x,
          y: Math.round(bottomStart),
          w: clampedDesired.w,
          h: Math.round(h),
        });
      }
    }

    let best: VideoRect | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const cand of candidates) {
      if (cand.w < 20 || cand.h < 16) continue;
      if (cand.x < 0 || cand.y < 0 || cand.x + cand.w > canvasW || cand.y + cand.h > canvasH) continue;
      if (forbidden.some((f) => rectsOverlap(cand, f, 0))) continue;

      const cx = cand.x + cand.w / 2;
      const cy = cand.y + cand.h / 2;
      const dist = Math.hypot(cx - desCx, cy - desCy);
      const shrinkPenalty =
        (Math.max(0, clampedDesired.w - cand.w) + Math.max(0, clampedDesired.h - cand.h)) * 4;
      const score = dist + shrinkPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    if (best) return best;
  }

  return clampedDesired;
}
