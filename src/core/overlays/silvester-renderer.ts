import type { SKRSContext2D } from '@napi-rs/canvas';
import type { OverlayLayer } from '../config/schema.js';
import { overlayFontFamily, parseColor, rgba, roundedRect } from './canvas-utils.js';
import type { LayerRenderContext } from './layer-templates.js';

export type SilvesterEffectMode = 'fireworks' | 'confetti' | 'sparkles' | 'mixed';
export type SilvesterIntensity = 'low' | 'medium' | 'high';
export type SilvesterCountdownPhase = 'normal' | 'final_minute' | 'final_ten' | 'celebration';

export interface SilvesterBurstEvent {
  id: string;
  kind: 'firework' | 'mega_salvo' | 'champagne' | 'confetti';
  label?: string;
  color?: string;
  count?: number;
  triggeredAtMs: number;
}

export interface SilvesterCountdownData {
  phase: SilvesterCountdownPhase;
  targetMs: number;
  targetYear: number;
  remainingSeconds: number;
  clockText: string;
  headline: string;
  celebrationText: string;
  hourProgress: number;
  celebrationElapsedMs: number;
  key: string;
}

const FESTIVE_COLORS = [
  '#fde047', // Champagne gold
  '#f59e0b', // Warm amber
  '#38bdf8', // Sky cobalt
  '#3b82f6', // RELAY cobalt
  '#fb7185', // Ruby rose
  '#34d399', // Emerald
  '#c084fc', // Violet
  '#f8fafc', // Spark white
] as const;

const GOLD_COLORS = ['#fde047', '#facc15', '#f59e0b', '#fef08a', '#ffffff'] as const;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * Resolves the target timestamp for a Silvester countdown.
 * Empty `customTarget` automatically picks the next Jan 1 00:00:00 local time,
 * keeping the current Jan 1 00:00:00 active during the celebration window.
 */
export function resolveSilvesterTargetMs(
  nowMs: number,
  customTarget = '',
  celebrationSeconds = 120,
): { targetMs: number; targetYear: number } {
  const celebrationMs = Math.max(10, celebrationSeconds) * 1000;
  const raw = customTarget.trim();
  if (raw) {
    const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
    if (hm) {
      const candidate = new Date(nowMs);
      candidate.setHours(Number(hm[1]), Number(hm[2]), hm[3] ? Number(hm[3]) : 0, 0);
      let ms = candidate.getTime();
      if (ms + celebrationMs < nowMs) {
        candidate.setDate(candidate.getDate() + 1);
        ms = candidate.getTime();
      }
      return { targetMs: ms, targetYear: new Date(ms).getFullYear() };
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      return { targetMs: parsed, targetYear: new Date(parsed).getFullYear() };
    }
  }

  const now = new Date(nowMs);
  const thisYearStart = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0).getTime();
  if (nowMs >= thisYearStart && nowMs <= thisYearStart + celebrationMs) {
    return { targetMs: thisYearStart, targetYear: now.getFullYear() };
  }
  const nextYear = now.getFullYear() + 1;
  const nextYearStart = new Date(nextYear, 0, 1, 0, 0, 0, 0).getTime();
  return { targetMs: nextYearStart, targetYear: nextYear };
}

export function formatSilvesterClock(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(remainingSeconds));
  const days = Math.floor(clamped / 86400);
  const hours = Math.floor((clamped % 86400) / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (days > 0) {
    return `${days}T · ${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`;
  }
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`;
}

export function resolveSilvesterCountdownData(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  mainText: string,
  subText: string,
): SilvesterCountdownData {
  const celebrationSec = Math.max(10, Math.min(600, layer.silvester_celebration_seconds ?? 120));
  const { targetMs, targetYear } = resolveSilvesterTargetMs(
    ctx.nowMs,
    layer.silvester_target ?? '',
    celebrationSec,
  );
  const diffMs = targetMs - ctx.nowMs;
  const remainingSeconds = Math.max(0, diffMs / 1000);
  const celebrationElapsedMs = diffMs <= 0 ? Math.max(0, -diffMs) : 0;

  let phase: SilvesterCountdownPhase = 'normal';
  if (diffMs <= 0 && celebrationElapsedMs <= celebrationSec * 1000) {
    phase = 'celebration';
  } else if (remainingSeconds <= 10 && remainingSeconds > 0) {
    phase = 'final_ten';
  } else if (remainingSeconds <= 60 && remainingSeconds > 0) {
    phase = 'final_minute';
  }

  const clockText = phase === 'celebration' ? '00:00:00' : formatSilvesterClock(remainingSeconds);
  const headline = mainText.trim() || `SILVESTER ${targetYear - 1} → ${targetYear}`;
  const celebrationText = subText.trim() || `FROHES NEUES JAHR ${targetYear}!`;
  const hourProgress =
    phase === 'celebration'
      ? 1
      : remainingSeconds >= 3600
        ? 0
        : Math.max(0, Math.min(1, 1 - remainingSeconds / 3600));

  const secBucket = phase === 'celebration' || phase === 'final_ten'
    ? Math.floor(ctx.nowMs / 100)
    : Math.ceil(remainingSeconds);
  const key = `${phase}|${secBucket}|${clockText}|${headline}|${celebrationText}`;
  return {
    phase,
    targetMs,
    targetYear,
    remainingSeconds,
    clockText,
    headline,
    celebrationText,
    hourProgress,
    celebrationElapsedMs,
    key,
  };
}

function drawFourPointStar(
  ctx: SKRSContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / 4;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function drawSilvesterCountdownHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: SilvesterCountdownData,
  nowMs: number,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const pad = Math.max(8, Math.min(style.padding, Math.floor(Math.min(w, h) * 0.16)));
  const accent = parseColor(style.accent_color, { r: 245, g: 158, b: 11, a: 1 });
  const textCol = parseColor(style.text_color, { r: 255, g: 251, b: 235, a: 1 });
  const subCol = parseColor(style.subtext_color, { r: 253, g: 230, b: 138, a: 0.9 });

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();

  // Subtle top festive shimmer bar
  const topGrad = ctx.createLinearGradient(0, 0, w, 0);
  topGrad.addColorStop(0, rgba({ ...accent, a: 0.18 }));
  topGrad.addColorStop(0.5, rgba({ r: 253, g: 224, b: 71, a: 0.95 }));
  topGrad.addColorStop(1, rgba({ ...accent, a: 0.18 }));
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, w, 3);

  const pulse = (Math.sin((nowMs % 1000) / 1000 * Math.PI * 2) + 1) / 2;

  if (data.phase === 'celebration') {
    // Festive celebratory shimmer inside HUD
    const glowGrad = ctx.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, Math.max(w, h) * 0.65);
    glowGrad.addColorStop(0, `rgba(253, 224, 71, ${0.18 + pulse * 0.14})`);
    glowGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, 0, w, h);

    // Decorative twinkling stars
    const starPositions = [
      [0.12, 0.28], [0.88, 0.26], [0.18, 0.76], [0.84, 0.74], [0.5, 0.16],
    ];
    for (let i = 0; i < starPositions.length; i += 1) {
      const [sx, sy] = starPositions[i]!;
      const starPhase = (Math.sin(nowMs * 0.006 + i * 1.3) + 1) / 2;
      const r = Math.max(3, Math.min(8, h * 0.06)) * (0.6 + starPhase * 0.7);
      ctx.fillStyle = `rgba(254, 240, 138, ${0.4 + starPhase * 0.55})`;
      drawFourPointStar(ctx, w * sx, h * sy, r, r * 0.32);
      ctx.fill();
    }

    const titleSize = Math.max(14, Math.min(style.font_size + 2, Math.round(h * 0.32)));
    const yearSize = Math.max(11, Math.min(style.subtext_size, Math.round(h * 0.17)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${yearSize}px ${font}`;
    ctx.fillStyle = rgba(subCol);
    ctx.fillText(`✦  ${data.targetYear}  ✦`, w / 2, h * 0.29, w - pad * 2);

    ctx.font = `800 ${titleSize}px ${font}`;
    ctx.shadowColor = 'rgba(250, 204, 21, 0.65)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#fef08a';
    ctx.fillText(data.celebrationText, w / 2, h * 0.62, w - pad * 2);
    ctx.restore();
    return;
  }

  if (data.phase === 'final_ten') {
    const sec = Math.max(1, Math.ceil(data.remainingSeconds));
    const frac = data.remainingSeconds - Math.floor(data.remainingSeconds);
    const scaleBoost = 1 + frac * 0.12;
    const bigSize = Math.max(24, Math.round(Math.min(h * 0.56, style.font_size * 1.8) * scaleBoost));
    const labelSize = Math.max(10, Math.min(style.subtext_size, Math.round(h * 0.16)));

    const halo = ctx.createRadialGradient(w / 2, h * 0.54, 4, w / 2, h * 0.54, Math.max(w, h) * 0.55);
    halo.addColorStop(0, `rgba(245, 158, 11, ${0.22 + frac * 0.18})`);
    halo.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${labelSize}px ${font}`;
    ctx.fillStyle = rgba(subCol);
    ctx.fillText(`COUNTDOWN ${data.targetYear}`, w / 2, Math.max(pad + labelSize * 0.5, h * 0.2), w - pad * 2);

    ctx.font = `800 ${bigSize}px ${font}`;
    ctx.shadowColor = 'rgba(250, 204, 21, 0.72)';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#fef08a';
    ctx.fillText(String(sec), w / 2, h * 0.62, w - pad * 2);
    ctx.restore();
    return;
  }

  // Normal or final_minute layout
  const isFinalMinute = data.phase === 'final_minute';
  const labelSize = Math.max(10, Math.min(style.subtext_size, Math.round(h * 0.19)));
  const clockSize = Math.max(16, Math.min(style.font_size + 6, Math.round(h * 0.42)));

  ctx.textAlign = style.align === 'left' ? 'left' : style.align === 'right' ? 'right' : 'center';
  const anchorX =
    style.align === 'left' ? pad : style.align === 'right' ? w - pad : w / 2;

  // Eyebrow title
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${labelSize}px ${font}`;
  ctx.fillStyle = rgba(subCol);
  const eyebrowY = Math.max(pad + labelSize * 0.5, h * 0.26);
  ctx.fillText(data.headline, anchorX, eyebrowY, Math.max(20, w - pad * 2));

  // Clock digits
  ctx.font = `800 ${clockSize}px ${font}`;
  if (isFinalMinute) {
    ctx.shadowColor = `rgba(250, 204, 21, ${0.4 + pulse * 0.35})`;
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#fde047';
  } else {
    ctx.fillStyle = rgba(textCol);
  }
  const clockY = h * 0.62;
  ctx.fillText(data.clockText, anchorX, clockY, Math.max(20, w - pad * 2));

  // Bottom hour-progress bar
  const barH = Math.max(3, Math.min(5, Math.round(h * 0.045)));
  const barY = h - barH;
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.fillRect(0, barY, w, barH);
  if (data.hourProgress > 0) {
    const barGrad = ctx.createLinearGradient(0, 0, w, 0);
    barGrad.addColorStop(0, rgba(accent));
    barGrad.addColorStop(1, '#fef08a');
    ctx.fillStyle = barGrad;
    ctx.fillRect(0, barY, Math.max(4, Math.round(w * data.hourProgress)), barH);
  }

  ctx.restore();
}

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
  secondaryColor: string;
  label?: string;
  trail: Array<{ x: number; y: number }>;
  sparkCount: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  age: number;
  life: number;
  twinkle: number;
}

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rot: number;
  vrot: number;
  swayPhase: number;
}

interface SparkleBubble {
  x: number;
  y: number;
  vy: number;
  radius: number;
  phase: number;
  isStar: boolean;
  color: string;
}

interface FloatingLabel {
  x: number;
  y: number;
  text: string;
  color: string;
  age: number;
  life: number;
}

const MAX_PARTICLES = 280;
const MAX_ROCKETS = 14;
const MAX_LABELS = 6;

function intensityFactor(intensity: SilvesterIntensity): number {
  if (intensity === 'low') return 0.55;
  if (intensity === 'high') return 1.65;
  return 1;
}

/**
 * Stateful Skia particle renderer for Silvester overlay effects (fireworks,
 * confetti, golden champagne sparkles, and on-demand chat/gift/midnight bursts).
 */
export class SilvesterEffectEngine {
  private rockets: Rocket[] = [];
  private sparks: Spark[] = [];
  private confetti: ConfettiPiece[] = [];
  private sparkles: SparkleBubble[] = [];
  private labels: FloatingLabel[] = [];
  private lastTickMs = 0;
  private nextAmbientRocketMs = 0;
  private initializedW = 0;
  private initializedH = 0;
  private readonly processedBurstIds = new Set<string>();

  clear(): void {
    this.rockets = [];
    this.sparks = [];
    this.confetti = [];
    this.sparkles = [];
    this.labels = [];
    this.lastTickMs = 0;
    this.nextAmbientRocketMs = 0;
    this.processedBurstIds.clear();
  }

  private pickColor(palette: readonly string[] = FESTIVE_COLORS): string {
    return palette[Math.floor(Math.random() * palette.length)] ?? '#fde047';
  }

  private spawnRocket(
    w: number,
    h: number,
    options?: { x?: number; targetY?: number; color?: string; label?: string; sparkCount?: number },
  ): void {
    if (this.rockets.length >= MAX_ROCKETS) return;
    const x = options?.x ?? w * (0.12 + Math.random() * 0.76);
    const targetY = options?.targetY ?? h * (0.16 + Math.random() * 0.34);
    const color = options?.color?.trim() || this.pickColor(FESTIVE_COLORS);
    const secondaryColor = this.pickColor(GOLD_COLORS);
    const flightTime = 0.65 + Math.random() * 0.35;
    const vy = -(h * 0.96 - targetY) / flightTime;
    const vx = (Math.random() - 0.5) * w * 0.08;
    this.rockets.push({
      x,
      y: h * 0.98,
      vx,
      vy,
      targetY,
      color,
      secondaryColor,
      label: options?.label,
      trail: [],
      sparkCount: options?.sparkCount ?? 30,
    });
  }

  private explode(x: number, y: number, color: string, secondaryColor: string, count: number, label?: string): void {
    const allowed = Math.max(8, Math.min(count, MAX_PARTICLES - this.sparks.length + 12));
    for (let i = 0; i < allowed; i += 1) {
      if (this.sparks.length >= MAX_PARTICLES) this.sparks.shift();
      const angle = (Math.PI * 2 * i) / allowed + (Math.random() - 0.5) * 0.18;
      const speed = 75 + Math.random() * 195;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color: i % 4 === 0 ? secondaryColor : color,
        size: 2.1 + Math.random() * 2.4,
        age: 0,
        life: 0.95 + Math.random() * 0.75,
        twinkle: Math.random() * Math.PI * 2,
      });
    }
    if (label && label.trim()) {
      if (this.labels.length >= MAX_LABELS) this.labels.shift();
      this.labels.push({
        x,
        y,
        text: label.trim().slice(0, 36),
        color,
        age: 0,
        life: 3.0,
      });
    }
  }

  private ensureAmbientPools(
    w: number,
    h: number,
    mode: SilvesterEffectMode,
    intensity: SilvesterIntensity,
  ): void {
    const factor = intensityFactor(intensity);
    const wantConfetti = mode === 'confetti' ? Math.round(48 * factor) : mode === 'mixed' ? Math.round(24 * factor) : 0;
    const wantSparkles = mode === 'sparkles' ? Math.round(46 * factor) : mode === 'mixed' ? Math.round(24 * factor) : 0;
    const resized = this.initializedW !== w || this.initializedH !== h;
    if (resized) {
      this.initializedW = w;
      this.initializedH = h;
      this.confetti = [];
      this.sparkles = [];
    }

    while (this.confetti.length < wantConfetti) {
      this.confetti.push({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 28,
        vy: 38 + Math.random() * 56,
        size: 5 + Math.random() * 7,
        color: this.pickColor(FESTIVE_COLORS),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 5,
        swayPhase: Math.random() * Math.PI * 2,
      });
    }
    if (this.confetti.length > wantConfetti) {
      this.confetti.length = wantConfetti;
    }

    while (this.sparkles.length < wantSparkles) {
      this.sparkles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        vy: -(18 + Math.random() * 34),
        radius: 2 + Math.random() * 4.5,
        phase: Math.random() * Math.PI * 2,
        isStar: Math.random() < 0.45,
        color: this.pickColor(GOLD_COLORS),
      });
    }
    if (this.sparkles.length > wantSparkles) {
      this.sparkles.length = wantSparkles;
    }
  }

  private consumeBursts(
    w: number,
    h: number,
    bursts: readonly SilvesterBurstEvent[] | undefined,
    nowMs: number,
  ): void {
    if (!bursts || bursts.length === 0) return;
    for (const burst of bursts) {
      if (this.processedBurstIds.has(burst.id)) continue;
      if (nowMs - burst.triggeredAtMs > 12_000) {
        this.processedBurstIds.add(burst.id);
        continue;
      }
      this.processedBurstIds.add(burst.id);
      if (this.processedBurstIds.size > 200) {
        const first = this.processedBurstIds.values().next().value;
        if (first) this.processedBurstIds.delete(first);
      }

      if (burst.kind === 'mega_salvo') {
        const rockets = Math.max(4, Math.min(8, burst.count ?? 6));
        for (let i = 0; i < rockets; i += 1) {
          this.spawnRocket(w, h, {
            x: w * (0.14 + (0.72 * i) / Math.max(1, rockets - 1)),
            targetY: h * (0.16 + (i % 3) * 0.08),
            color: burst.color || this.pickColor(FESTIVE_COLORS),
            label: i === Math.floor(rockets / 2) ? burst.label : undefined,
            sparkCount: 38,
          });
        }
      } else if (burst.kind === 'champagne') {
        const count = Math.max(18, Math.min(48, burst.count ?? 30));
        this.explode(
          w * (0.28 + Math.random() * 0.44),
          h * (0.35 + Math.random() * 0.25),
          '#fde047',
          '#ffffff',
          count,
          burst.label,
        );
      } else if (burst.kind === 'confetti') {
        const extra = Math.min(30, burst.count ?? 22);
        for (let i = 0; i < extra; i += 1) {
          this.confetti.push({
            x: w * (0.15 + Math.random() * 0.7),
            y: -10 - Math.random() * 40,
            vx: (Math.random() - 0.5) * 60,
            vy: 60 + Math.random() * 75,
            size: 6 + Math.random() * 7,
            color: this.pickColor(FESTIVE_COLORS),
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 6,
            swayPhase: Math.random() * Math.PI * 2,
          });
        }
        if (burst.label) {
          if (this.labels.length >= MAX_LABELS) this.labels.shift();
          this.labels.push({
            x: w * 0.5,
            y: h * 0.32,
            text: burst.label.slice(0, 36),
            color: '#fde047',
            age: 0,
            life: 3.0,
          });
        }
      } else {
        const count = Math.max(1, Math.min(4, burst.count ?? 1));
        for (let i = 0; i < count; i += 1) {
          this.spawnRocket(w, h, {
            color: burst.color || this.pickColor(FESTIVE_COLORS),
            label: i === 0 ? burst.label : undefined,
            sparkCount: 34,
          });
        }
      }
    }
  }

  drawStudioPreview(
    ctx: SKRSContext2D,
    w: number,
    h: number,
    mode: SilvesterEffectMode,
  ): void {
    ctx.save();
    // Deterministic festive preview for Overlay Studio
    if (mode === 'fireworks' || mode === 'mixed') {
      const centers = [
        { x: w * 0.28, y: h * 0.28, r: Math.min(w, h) * 0.14, color: '#fde047', rays: 20 },
        { x: w * 0.72, y: h * 0.34, r: Math.min(w, h) * 0.12, color: '#38bdf8', rays: 18 },
        { x: w * 0.52, y: h * 0.22, r: Math.min(w, h) * 0.11, color: '#fb7185', rays: 16 },
      ];
      for (const c of centers) {
        for (let i = 0; i < c.rays; i += 1) {
          const a = (Math.PI * 2 * i) / c.rays;
          const x2 = c.x + Math.cos(a) * c.r;
          const y2 = c.y + Math.sin(a) * c.r;
          ctx.strokeStyle = c.color;
          ctx.globalAlpha = 0.72;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(c.x + Math.cos(a) * c.r * 0.22, c.y + Math.sin(a) * c.r * 0.22);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.globalAlpha = 0.92;
          ctx.beginPath();
          ctx.arc(x2, y2, 2.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    if (mode === 'confetti' || mode === 'mixed') {
      const count = mode === 'confetti' ? 36 : 18;
      for (let i = 0; i < count; i += 1) {
        const px = ((i * 73) % 94 + 3) / 100 * w;
        const py = ((i * 41) % 88 + 6) / 100 * h;
        const color = FESTIVE_COLORS[i % FESTIVE_COLORS.length]!;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate((i * 0.65) % Math.PI);
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = color;
        ctx.fillRect(-5, -2.5, 10, 5);
        ctx.restore();
      }
    }
    if (mode === 'sparkles' || mode === 'mixed') {
      const count = mode === 'sparkles' ? 32 : 16;
      for (let i = 0; i < count; i += 1) {
        const px = ((i * 59 + 17) % 92 + 4) / 100 * w;
        const py = ((i * 37 + 11) % 86 + 7) / 100 * h;
        const r = 3 + (i % 4) * 1.8;
        ctx.globalAlpha = 0.78;
        ctx.fillStyle = GOLD_COLORS[i % GOLD_COLORS.length]!;
        if (i % 2 === 0) {
          drawFourPointStar(ctx, px, py, r * 1.5, r * 0.45);
          ctx.fill();
        } else {
          ctx.strokeStyle = 'rgba(253, 224, 71, 0.72)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  render(
    ctx: SKRSContext2D,
    w: number,
    h: number,
    layer: OverlayLayer,
    nowMs: number,
    bursts?: readonly SilvesterBurstEvent[],
  ): void {
    const mode: SilvesterEffectMode = layer.silvester_effect ?? 'fireworks';
    const intensity: SilvesterIntensity = layer.silvester_intensity ?? 'medium';
    const dt = this.lastTickMs > 0
      ? Math.min(0.12, Math.max(0.008, (nowMs - this.lastTickMs) / 1000))
      : 0.05;
    this.lastTickMs = nowMs;

    this.ensureAmbientPools(w, h, mode, intensity);
    this.consumeBursts(w, h, bursts, nowMs);

    // Ambient firework spawning
    if (mode === 'fireworks' || mode === 'mixed') {
      const baseInterval =
        mode === 'fireworks'
          ? intensity === 'high' ? 850 : intensity === 'low' ? 2400 : 1450
          : intensity === 'high' ? 1400 : intensity === 'low' ? 3200 : 2200;
      if (nowMs >= this.nextAmbientRocketMs) {
        this.spawnRocket(w, h, { sparkCount: intensity === 'high' ? 36 : 26 });
        this.nextAmbientRocketMs = nowMs + baseInterval * (0.7 + Math.random() * 0.6);
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();

    // Update & draw sparkles / champagne bubbles
    for (const s of this.sparkles) {
      s.y += s.vy * dt;
      s.phase += dt * 3.2;
      s.x += Math.sin(s.phase) * 9 * dt;
      if (s.y < -12) {
        s.y = h + 10;
        s.x = Math.random() * w;
      }
      const alpha = 0.35 + ((Math.sin(s.phase * 1.4) + 1) / 2) * 0.55;
      ctx.globalAlpha = alpha;
      if (s.isStar) {
        ctx.fillStyle = s.color;
        drawFourPointStar(ctx, s.x, s.y, s.radius * 1.6, s.radius * 0.45);
        ctx.fill();
      } else {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Update & draw confetti
    for (let i = this.confetti.length - 1; i >= 0; i -= 1) {
      const c = this.confetti[i]!;
      c.swayPhase += dt * 3.1;
      c.x += (c.vx + Math.sin(c.swayPhase) * 24) * dt;
      c.y += c.vy * dt;
      c.rot += c.vrot * dt;
      if (c.y > h + 16) {
        if (mode === 'confetti' || mode === 'mixed') {
          c.y = -12;
          c.x = Math.random() * w;
        } else {
          this.confetti.splice(i, 1);
          continue;
        }
      }
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.scale(1, Math.max(0.25, Math.abs(Math.cos(c.swayPhase))));
      ctx.globalAlpha = 0.88;
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.size / 2, -c.size * 0.28, c.size, c.size * 0.56);
      ctx.restore();
    }

    // Update & draw rockets
    for (let i = this.rockets.length - 1; i >= 0; i -= 1) {
      const r = this.rockets[i]!;
      r.trail.push({ x: r.x, y: r.y });
      if (r.trail.length > 7) r.trail.shift();
      r.x += r.vx * dt;
      r.y += r.vy * dt;
      r.vy += 120 * dt; // subtle gravity

      if (r.trail.length > 1) {
        for (let t = 1; t < r.trail.length; t += 1) {
          const prev = r.trail[t - 1]!;
          const curr = r.trail[t]!;
          ctx.globalAlpha = (t / r.trail.length) * 0.8;
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(curr.x, curr.y);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(r.x, r.y, 2.8, 0, Math.PI * 2);
      ctx.fill();

      if (r.y <= r.targetY || r.vy >= -20) {
        this.explode(r.x, r.y, r.color, r.secondaryColor, r.sparkCount, r.label);
        this.rockets.splice(i, 1);
      }
    }

    // Update & draw explosion sparks
    for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
      const p = this.sparks[i]!;
      p.age += dt;
      if (p.age >= p.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      const prevX = p.x;
      const prevY = p.y;
      p.vx *= Math.pow(0.92, dt * 15);
      p.vy *= Math.pow(0.92, dt * 15);
      p.vy += 145 * dt; // gravity
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      const lifeRatio = 1 - p.age / p.life;
      const twinkle = 0.65 + 0.35 * Math.sin(p.age * 18 + p.twinkle);
      ctx.globalAlpha = Math.max(0, lifeRatio * twinkle);
      ctx.strokeStyle = p.color;
      ctx.lineWidth = Math.max(1.2, p.size * lifeRatio);
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = Math.max(0, lifeRatio * 0.8);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(1, p.size * 0.45 * lifeRatio), 0, Math.PI * 2);
      ctx.fill();
    }

    // Update & draw floating burst labels (e.g. !rakete @User or Gift user)
    if (this.labels.length > 0) {
      const font = overlayFontFamily();
      const fontSize = Math.max(14, Math.min(24, Math.round(h * 0.022)));
      ctx.font = `700 ${fontSize}px ${font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = this.labels.length - 1; i >= 0; i -= 1) {
        const lbl = this.labels[i]!;
        lbl.age += dt;
        if (lbl.age >= lbl.life) {
          this.labels.splice(i, 1);
          continue;
        }
        lbl.y -= 18 * dt;
        const fadeIn = Math.min(1, lbl.age / 0.25);
        const fadeOut = Math.min(1, (lbl.life - lbl.age) / 0.7);
        const alpha = Math.max(0, Math.min(1, fadeIn * fadeOut));
        const textW = Math.min(w * 0.6, ctx.measureText(lbl.text).width + 24);
        const pillH = Math.round(fontSize * 1.55);
        const px = Math.max(12, Math.min(w - textW - 12, lbl.x - textW / 2));
        const py = Math.max(12, Math.min(h - pillH - 12, lbl.y - pillH / 2));

        ctx.save();
        ctx.globalAlpha = alpha;
        roundedRect(ctx, px, py, textW, pillH, Math.round(pillH / 2));
        ctx.fillStyle = 'rgba(9, 13, 26, 0.82)';
        ctx.fill();
        ctx.strokeStyle = lbl.color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#fffbeb';
        ctx.fillText(lbl.text, px + textW / 2, py + pillH / 2, textW - 16);
        ctx.restore();
      }
    }

    ctx.restore();
  }
}
