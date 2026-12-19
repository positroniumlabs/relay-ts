import type { Canvas, Image, SKRSContext2D } from '@napi-rs/canvas';
import type { OverlayLayer } from '../config/schema.js';
import {
  computeMatchRemainingSeconds,
  computeMatchSplitPct,
  sampleMatchSnapshot,
} from '../earnings/match.js';
import type { BlizzardCharacterData } from '../integrations/blizzard/service.js';
import {
  buildQueueWindow,
  renderStandardChatPanel,
  SAMPLE_MESSAGES,
  type ChatQueueInput,
} from './chat-engine.js';
import type { ChatMessage } from './chat-service.js';
import {
  DEFAULT_GIFT_ALERT_TEMPLATE,
  drawGiftAlertCard,
  type ActiveGiftAlert,
} from './gift-alert-renderer.js';
import {
  formatUptime,
  overlayFontFamily,
  parseColor,
  rgba,
  roundedRect,
} from './canvas-utils.js';
import {
  formatDecimalDe,
  formatNumberDe,
  hasToktrackerData,
  resolveGoalMetrics,
  resolveShutdownCountdownValues,
  resolveWowCharacter,
  stateLabel,
  type LayerRenderContext,
} from './layer-templates.js';

function applyHudTextShadow(ctx: SKRSContext2D, layer: OverlayLayer): void {
  const bg = parseColor(layer.style.bg_color, { r: 0, g: 0, b: 0, a: 0 });
  if (bg.a > 0.05) {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    return;
  }
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 1;
}

function truncateHudText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

export function resolveStatusHudData(layer: OverlayLayer, ctx: LayerRenderContext, mainText: string) {
  const stateText = stateLabel(ctx);
  const dotColor =
    stateText === 'LIVE'
      ? layer.style.accent_color || '#22d3ee'
      : stateText === 'PAUSE' || stateText === 'RECONNECT'
        ? '#f59e0b'
        : stateText === 'FEHLER' || stateText === 'OFFLINE'
          ? '#ef4444'
          : '#94a3b8';
  const name = ctx.streamer?.tiktok
    ? `@${ctx.streamer.tiktok.replace(/^@/, '')}`
    : ctx.streamer?.name || (ctx.sample || ctx.forceVisibleInStudio ? '@creator_live' : 'RELAY');
  const viewerCount =
    ctx.viewers !== undefined && ctx.viewers !== null
      ? ctx.viewers
      : ctx.sample || ctx.forceVisibleInStudio
        ? 1284
        : null;
  const viewerLabel = viewerCount !== null ? `👥 ${formatNumberDe(viewerCount)}` : null;
  const uptime = ctx.sessionStartedAtMs
    ? formatUptime(Math.max(0, ctx.nowMs - ctx.sessionStartedAtMs))
    : ctx.sample || ctx.forceVisibleInStudio
      ? '01:24:10'
      : '00:00:00';
  const custom = mainText.trim();
  const key = `${stateText}|${name}|${viewerLabel ?? ''}|${uptime}|${custom}`;
  return { stateText, dotColor, name, viewerLabel, uptime, custom, key };
}

export function drawStatusHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveStatusHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const cy = h / 2;
  const weight = style.font_weight === 'bold' ? '700' : '600';
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.56)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const dotRgba = rgba(parseColor(data.dotColor, { r: 34, g: 211, b: 238, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = Math.max(8, padX);
  const dotR = Math.max(3, Math.round(fontSize * 0.22));
  ctx.fillStyle = dotRgba;
  ctx.beginPath();
  ctx.arc(cursorX + dotR, cy, dotR, 0, Math.PI * 2);
  ctx.fill();
  cursorX += dotR * 2 + 8;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  if (data.custom) {
    ctx.font = `${weight} ${fontSize}px ${font}`;
    ctx.fillStyle = mainColor;
    ctx.fillText(truncateHudText(ctx, data.custom, Math.max(20, w - cursorX - padX)), cursorX, cy);
    ctx.restore();
    return;
  }

  ctx.font = `700 ${Math.max(10, fontSize - 1)}px ${font}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(data.stateText, cursorX, cy);
  cursorX += ctx.measureText(data.stateText).width + 8;

  const drawSep = () => {
    if (cursorX + 16 > w - padX) return false;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillText('·', cursorX, cy);
    cursorX += 10;
    return true;
  };

  if (drawSep()) {
    ctx.font = `${weight} ${fontSize}px ${font}`;
    ctx.fillStyle = mainColor;
    const maxNameW = Math.max(30, w - cursorX - padX - 60);
    const label = truncateHudText(ctx, data.name, maxNameW);
    ctx.fillText(label, cursorX, cy);
    cursorX += ctx.measureText(label).width + 8;
  }

  if (data.viewerLabel && drawSep()) {
    ctx.font = `600 ${fontSize}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    if (cursorX + ctx.measureText(data.viewerLabel).width <= w - padX) {
      ctx.fillText(data.viewerLabel, cursorX, cy);
      cursorX += ctx.measureText(data.viewerLabel).width + 8;
    }
  }

  if (drawSep()) {
    ctx.font = `600 ${fontSize}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    if (cursorX + 20 < w - padX) {
      ctx.fillText(truncateHudText(ctx, data.uptime, w - cursorX - padX), cursorX, cy);
    }
  }
  ctx.restore();
}

export interface AutoLiveHudPalette {
  dot: string;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  outerBorder: string;
}

const AUTOLIVE_PALETTES: Record<
  'HALB' | 'VOLL' | 'ASSIST' | 'AUS',
  AutoLiveHudPalette
> = {
  HALB: {
    dot: '#22c55e',
    pillBg: 'rgba(34, 197, 94, 0.22)',
    pillBorder: 'rgba(34, 197, 94, 0.55)',
    pillText: '#86efac',
    outerBorder: 'rgba(34, 197, 94, 0.55)',
  },
  VOLL: {
    dot: '#f59e0b',
    pillBg: 'rgba(245, 158, 11, 0.22)',
    pillBorder: 'rgba(245, 158, 11, 0.58)',
    pillText: '#fcd34d',
    outerBorder: 'rgba(245, 158, 11, 0.55)',
  },
  ASSIST: {
    dot: '#3b82f6',
    pillBg: 'rgba(59, 130, 246, 0.24)',
    pillBorder: 'rgba(59, 130, 246, 0.6)',
    pillText: '#93c5fd',
    outerBorder: 'rgba(59, 130, 246, 0.58)',
  },
  AUS: {
    dot: '#64748b',
    pillBg: 'rgba(148, 163, 184, 0.16)',
    pillBorder: 'rgba(148, 163, 184, 0.35)',
    pillText: '#cbd5e1',
    outerBorder: 'rgba(148, 163, 184, 0.35)',
  },
};

export function resolveAutoLiveHudData(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  mainText: string,
  subText = '',
) {
  const hasTelemetry = ctx.telemetry?.autoLiveEnabled !== undefined;
  const active = hasTelemetry
    ? Boolean(ctx.telemetry?.autoLiveEnabled)
    : Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const rawMode = ctx.telemetry?.autoLiveMode;
  const modeLabel: 'HALB' | 'VOLL' | 'ASSIST' | 'AUS' = active
    ? rawMode === 'full'
      ? 'VOLL'
      : rawMode === 'assist'
        ? 'ASSIST'
        : 'HALB'
    : 'AUS';
  const palette = AUTOLIVE_PALETTES[modeLabel];
  const isAssist = modeLabel === 'ASSIST';
  const label = mainText.trim() || 'AUTOLIVE';
  const timerSec = ctx.telemetry?.autoLiveTimerSeconds ?? null;
  const timerSub = timerSec && timerSec > 0 ? `in ${timerSec}s` : '';
  const sub = subText.trim() || timerSub;
  const rawAccent = layer.style.accent_color.trim();
  const hasCustomAccent = Boolean(rawAccent) && rawAccent.toLowerCase() !== '#22c55e';
  const dotColor = active ? (hasCustomAccent ? rawAccent : palette.dot) : palette.dot;
  const rawBorder = layer.style.border_color.trim();
  const usesDefaultBorder =
    !rawBorder || /^rgba\(\s*34\s*,\s*197\s*,\s*94/i.test(rawBorder);
  const outerBorderColor = usesDefaultBorder ? palette.outerBorder : rawBorder;
  const key = `${active ? 1 : 0}|${modeLabel}|${label}|${sub}|${dotColor}|${outerBorderColor}`;
  return { active, isAssist, modeLabel, label, sub, dotColor, outerBorderColor, palette, key };
}

export function drawAutoLiveHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveAutoLiveHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(8, Math.min(style.padding, Math.floor(w / 4)));
  const cy = h / 2;
  const weight = style.font_weight === 'bold' ? '700' : '600';
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.56)));
  const subSize = Math.max(9, Math.min(style.subtext_size || Math.round(fontSize * 0.8), Math.round(h * 0.46)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 203, g: 213, b: 225, a: 0.85 }));
  const dotRgba = rgba(parseColor(data.dotColor, { r: 34, g: 197, b: 94, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = padX;
  const dotR = Math.max(3, Math.round(fontSize * 0.24));
  const dotCx = cursorX + dotR;
  if (data.active) {
    // Soft outer tally ring + glowing core LED
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(dotCx, cy, dotR * 1.85, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = dotRgba;
    ctx.shadowBlur = 8;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(dotCx, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else {
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(dotCx, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  cursorX += dotR * 2 + 9;

  const modeFontSize = Math.max(9, Math.round(fontSize * 0.76));
  ctx.font = `700 ${modeFontSize}px ${font}`;
  const modePillPadX = 7;
  const modePillW = Math.ceil(ctx.measureText(data.modeLabel).width + modePillPadX * 2);
  const modeH = Math.min(h - 6, Math.max(14, Math.round(modeFontSize * 1.48)));
  const modeY = cy - modeH / 2;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `${weight} ${fontSize}px ${font}`;
  const hasSub = Boolean(data.sub);
  const reserveRight = modePillW + 8 + padX;
  const maxLabelW = hasSub
    ? Math.max(24, Math.floor((w - cursorX - reserveRight) * 0.65))
    : Math.max(24, w - cursorX - reserveRight);
  const label = truncateHudText(ctx, data.label, maxLabelW);
  ctx.fillStyle = data.active ? mainColor : 'rgba(226,232,240,0.72)';
  ctx.fillText(label, cursorX, cy);
  cursorX += ctx.measureText(label).width + 8;

  // Anchor mode pill cleanly right after the label (or flush right when subtext is present)
  const pillX = hasSub
    ? Math.max(cursorX, w - padX - modePillW)
    : Math.min(cursorX, w - padX - modePillW);

  if (pillX >= cursorX - 2 && pillX + modePillW <= w - padX + 2) {
    roundedRect(ctx, pillX, modeY, modePillW, modeH, Math.min(4, modeH / 2));
    ctx.fillStyle = data.palette.pillBg;
    ctx.fill();
    ctx.strokeStyle = data.palette.pillBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = `700 ${modeFontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = data.palette.pillText;
    ctx.fillText(data.modeLabel, pillX + modePillW / 2, cy);
  }

  if (hasSub) {
    const subStart = cursorX;
    const subAvail = (pillX >= cursorX ? pillX : w - padX) - subStart - 8;
    if (subAvail > 28) {
      ctx.font = `500 ${subSize}px ${font}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = subColor;
      const subDisplay = truncateHudText(ctx, `· ${data.sub}`, subAvail);
      ctx.fillText(subDisplay, subStart, cy);
    }
  }
  ctx.restore();
}

export function resolveEarningsHudData(layer: OverlayLayer, ctx: LayerRenderContext) {
  const tokOk = hasToktrackerData(ctx);
  const useSample = Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const coins = tokOk
    ? (ctx.earningsCard?.coins ?? ctx.earnings?.coins ?? (useSample ? 42505 : null))
    : useSample
      ? 42505
      : null;
  const net = tokOk
    ? (ctx.earningsCard?.net ?? ctx.earnings?.net ?? (useSample ? 205.28 : null))
    : useSample
      ? 205.28
      : null;
  const currency = ctx.earningsCard?.currency || ctx.earnings?.currency || 'EUR';
  const symbol = currency === 'USD' ? '$' : '€';
  const coinsLabel = coins !== null ? `${formatNumberDe(coins)} Coins` : '';
  const netLabel = net !== null ? `${symbol}${formatDecimalDe(net)}` : '';
  const showGoal = Boolean(layer.show_goal_bar);
  const goal = showGoal ? resolveGoalMetrics(layer, ctx) : null;
  const key = `${coinsLabel}|${netLabel}|${showGoal ? `${goal?.value}:${goal?.target}:${goal?.unavailable ?? false}` : '0'}`;
  return { coinsLabel, netLabel, showGoal, goal, key };
}

export interface MatchHudData {
  active: boolean;
  status: 'idle' | 'active' | 'punish' | 'finished';
  statusBadge: string;
  selfName: string;
  selfScore: number;
  oppName: string;
  oppScore: number;
  selfPct: number;
  oppPct: number;
  remainingText: string;
  outcome: 'winning' | 'losing' | 'tie' | 'won' | 'lost' | null;
  key: string;
}

export function resolveMatchHudData(_layer: OverlayLayer, ctx: LayerRenderContext): MatchHudData {
  const useSample = Boolean(ctx.sample || ctx.forceVisibleInStudio);
  const snap = ctx.match?.battle_id || ctx.match?.active
    ? ctx.match
    : useSample
      ? sampleMatchSnapshot(ctx.nowMs)
      : null;

  if (!snap || snap.status === 'idle') {
    return {
      active: false,
      status: 'idle',
      statusBadge: 'IDLE',
      selfName: ctx.streamer?.name || 'Streamer',
      selfScore: 0,
      oppName: '–',
      oppScore: 0,
      selfPct: 50,
      oppPct: 50,
      remainingText: '–',
      outcome: null,
      key: 'idle',
    };
  }

  const remainingSec = computeMatchRemainingSeconds(snap, ctx.nowMs);
  const remainingText =
    remainingSec !== null
      ? `${String(Math.floor(remainingSec / 60)).padStart(2, '0')}:${String(remainingSec % 60).padStart(2, '0')}`
      : '–';
  const { selfPct, oppPct } = computeMatchSplitPct(snap);
  const selfName = snap.self?.display_name || snap.self?.username || ctx.streamer?.name || 'Du';
  const oppName = snap.challenger?.display_name || snap.challenger?.username || 'Gegner';
  const selfScore = snap.self?.score ?? 0;
  const oppScore = snap.challenger?.score ?? 0;
  const statusBadge =
    snap.status === 'punish'
      ? 'STRAFZEIT'
      : snap.status === 'finished'
        ? snap.outcome === 'won'
          ? 'SIEG'
          : snap.outcome === 'lost'
            ? 'NIEDERLAGE'
            : 'REMIS'
        : 'LIVE MATCH';
  const key = `${snap.battle_id ?? ''}|${snap.status}|${snap.outcome ?? ''}|${selfName}|${selfScore}|${oppName}|${oppScore}|${remainingText}`;
  return {
    active: true,
    status: snap.status,
    statusBadge,
    selfName,
    selfScore,
    oppName,
    oppScore,
    selfPct,
    oppPct,
    remainingText,
    outcome: snap.outcome,
    key,
  };
}

export function drawMatchHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: MatchHudData,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(10, Math.min(style.padding, Math.floor(w / 8)));
  const padY = Math.max(6, Math.min(12, Math.floor(h / 8)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.78 }));
  const selfColor = rgba(parseColor(style.accent_color, { r: 59, g: 130, b: 246, a: 1 }));
  const oppColor = '#ef4444';

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  // Top row: badge left, timer right
  const topH = Math.max(16, Math.round(h * 0.28));
  const badgeSize = Math.max(9, Math.min(13, Math.round(topH * 0.62)));
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${badgeSize}px ${font}`;
  ctx.textAlign = 'left';
  ctx.fillStyle =
    data.status === 'punish'
      ? '#f59e0b'
      : data.outcome === 'won'
        ? '#22c55e'
        : data.outcome === 'lost'
          ? '#ef4444'
          : selfColor;
  ctx.fillText(data.statusBadge, padX, padY + badgeSize * 0.55);

  if (data.remainingText !== '–') {
    ctx.textAlign = 'right';
    ctx.fillStyle = mainColor;
    ctx.font = `700 ${Math.max(10, Math.min(15, badgeSize + 1))}px ${font}`;
    ctx.fillText(data.remainingText, w - padX, padY + badgeSize * 0.55);
  }

  // Names & scores row
  const midY = Math.round(h * 0.53);
  const scoreSize = Math.max(12, Math.min(style.font_size, Math.round(h * 0.26)));
  const nameSize = Math.max(10, Math.min(style.subtext_size, Math.round(scoreSize * 0.68)));
  const halfW = Math.max(40, (w - padX * 2) / 2 - 8);

  ctx.textAlign = 'left';
  ctx.font = `600 ${nameSize}px ${font}`;
  ctx.fillStyle = subColor;
  ctx.fillText(truncateHudText(ctx, data.selfName, halfW), padX, midY - scoreSize * 0.55);
  ctx.font = `700 ${scoreSize}px ${font}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(formatNumberDe(data.selfScore), padX, midY + scoreSize * 0.35);

  ctx.textAlign = 'right';
  ctx.font = `600 ${nameSize}px ${font}`;
  ctx.fillStyle = subColor;
  ctx.fillText(truncateHudText(ctx, data.oppName, halfW), w - padX, midY - scoreSize * 0.55);
  ctx.font = `700 ${scoreSize}px ${font}`;
  ctx.fillStyle = mainColor;
  ctx.fillText(formatNumberDe(data.oppScore), w - padX, midY + scoreSize * 0.35);

  // Split progress bar along bottom
  const barH = Math.max(6, Math.min(12, Math.round(h * 0.14)));
  const barY = h - padY - barH;
  const barW = Math.max(24, w - padX * 2);
  const selfW = Math.max(0, Math.min(barW, Math.round((barW * data.selfPct) / 100)));

  ctx.fillStyle = oppColor;
  roundedRect(ctx, padX, barY, barW, barH, barH / 2);
  ctx.fill();

  if (selfW > 0) {
    ctx.save();
    roundedRect(ctx, padX, barY, barW, barH, barH / 2);
    ctx.clip();
    ctx.fillStyle = selfColor;
    ctx.fillRect(padX, barY, selfW, barH);
    ctx.restore();
  }

  ctx.restore();
}

export function drawEarningsHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveEarningsHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const hasGoalBar = data.showGoal && data.goal && !data.goal.unavailable;
  const cy = hasGoalBar ? Math.max(12, Math.round((h - 10) / 2)) : h / 2;
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round((hasGoalBar ? h - 10 : h) * 0.56)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentRgba = rgba(parseColor(style.accent_color, { r: 103, g: 232, b: 249, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = Math.max(8, padX);
  const dotR = Math.max(3, Math.round(fontSize * 0.2));
  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.arc(cursorX + dotR, cy, dotR, 0, Math.PI * 2);
  ctx.fill();
  cursorX += dotR * 2 + 8;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `600 ${fontSize}px ${font}`;

  if (!data.coinsLabel && !data.netLabel) {
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillText('Einnahmen: –', cursorX, cy, Math.max(20, w - cursorX - padX));
  } else {
    if (data.coinsLabel) {
      ctx.fillStyle = mainColor;
      ctx.fillText(data.coinsLabel, cursorX, cy);
      cursorX += ctx.measureText(data.coinsLabel).width + 8;
    }
    if (data.coinsLabel && data.netLabel && cursorX + 12 < w - padX) {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillText('·', cursorX, cy);
      cursorX += 10;
    }
    if (data.netLabel && cursorX + 16 < w - padX) {
      ctx.fillStyle = accentRgba;
      ctx.font = `700 ${fontSize}px ${font}`;
      ctx.fillText(truncateHudText(ctx, data.netLabel, w - cursorX - padX), cursorX, cy);
    }
  }

  if (hasGoalBar && data.goal) {
    const barX = Math.max(8, padX);
    const barW = Math.max(16, w - barX * 2);
    const barY = h - 9;
    ctx.fillStyle = rgba(parseColor(style.track_color, { r: 255, g: 255, b: 255, a: 0.14 }));
    roundedRect(ctx, barX, barY, barW, 3.5, 1.75);
    ctx.fill();
    if (data.goal.ratio > 0) {
      ctx.fillStyle = accentRgba;
      roundedRect(ctx, barX, barY, Math.max(4, barW * data.goal.ratio), 3.5, 1.75);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function resolveMusicHudData(ctx: LayerRenderContext): string {
  if (ctx.music) {
    return ctx.music.paused ? `${ctx.music.name} (Pause)` : ctx.music.name;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) return 'Lo-Fi Nightstream';
  return '–';
}

export function drawMusicHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  label: string,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const cy = h / 2;
  const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.56)));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentRgba = rgba(parseColor(style.accent_color, { r: 34, g: 211, b: 238, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  let cursorX = Math.max(8, padX);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 ${fontSize}px ${font}`;
  ctx.fillStyle = accentRgba;
  ctx.fillText('♪', cursorX, cy);
  cursorX += ctx.measureText('♪').width + 8;

  ctx.font = `600 ${fontSize}px ${font}`;
  ctx.fillStyle = mainColor;
  const availW = Math.max(20, w - cursorX - padX);
  ctx.fillText(truncateHudText(ctx, label, availW), cursorX, cy);
  ctx.restore();
}

export function resolveQueueHudData(layer: OverlayLayer, ctx: LayerRenderContext): ChatQueueInput {
  if (ctx.queue && ctx.queue.labels.length > 0) {
    return ctx.queue;
  }
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return { labels: ['Streamer A', 'Clip B', 'Streamer C'], activeIndex: 1 };
  }
  return { labels: [], activeIndex: null };
}

export function drawQueueHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  queue: ChatQueueInput,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const maxEntries = Math.max(1, Math.min(10, layer.queue_max_entries ?? 5));
  const itemFont = Math.max(10, Math.min(style.font_size, Math.round(h * 0.42)));
  const headerFont = Math.max(9, Math.round(itemFont * 0.8));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentRgba = rgba(parseColor(style.accent_color, { r: 34, g: 211, b: 238, a: 1 }));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  const headerY = Math.max(6, Math.round(h * 0.14));
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = `700 ${headerFont}px ${font}`;
  ctx.fillStyle = 'rgba(255,255,255,0.52)';
  ctx.fillText('REGIE-QUEUE', padX, headerY);

  if (queue.activeIndex !== null && queue.activeIndex >= 0 && queue.labels.length > 0) {
    ctx.textAlign = 'right';
    ctx.fillStyle = accentRgba;
    ctx.fillText(`${queue.activeIndex + 1}/${queue.labels.length}`, w - padX, headerY);
  }

  ctx.textAlign = 'left';
  const rowY = Math.max(headerY + headerFont + 3, h - itemFont - Math.max(8, Math.round(h * 0.18)));
  if (queue.labels.length === 0) {
    ctx.font = `600 ${itemFont}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillText('Keine Einträge', padX, rowY, Math.max(20, w - padX * 2));
    ctx.restore();
    return;
  }

  const win = buildQueueWindow(queue.labels, queue.activeIndex, maxEntries);
  ctx.font = `600 ${itemFont}px ${font}`;
  let x = padX;
  const maxX = w - padX;
  const availW = Math.max(40, maxX - x);
  const sep = ' → ';
  const sepW = ctx.measureText(sep).width;
  const ellipsisW = ctx.measureText('… ').width;

  let startIdx = 0;
  if (win.activeOffset > 0) {
    while (startIdx < win.activeOffset) {
      const hasLead = win.hasBefore || startIdx > 0;
      let needed = hasLead ? ellipsisW : 0;
      for (let j = startIdx; j <= win.activeOffset; j += 1) {
        if (j > startIdx) needed += sepW;
        const txt = j === win.activeOffset ? `▶ ${win.labels[j]}` : win.labels[j]!;
        needed += ctx.measureText(txt).width;
      }
      if (needed <= availW) break;
      startIdx += 1;
    }
  }

  if (win.hasBefore || startIdx > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillText('… ', x, rowY);
    x += ellipsisW;
  }

  for (let i = startIdx; i < win.labels.length; i += 1) {
    if (i > startIdx) {
      if (x + sepW > maxX) break;
      ctx.fillStyle = 'rgba(255,255,255,0.32)';
      ctx.fillText(sep, x, rowY);
      x += sepW;
    }
    const isActive = i === win.activeOffset;
    const rawLabel = isActive ? `▶ ${win.labels[i]}` : win.labels[i]!;
    const lw = ctx.measureText(rawLabel).width;
    if (x + lw > maxX) {
      if (isActive) {
        ctx.fillStyle = accentRgba;
        ctx.fillText(truncateHudText(ctx, rawLabel, Math.max(20, maxX - x)), x, rowY);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.fillText('…', x, rowY);
      }
      break;
    }
    ctx.fillStyle = isActive ? accentRgba : mainColor;
    ctx.fillText(rawLabel, x, rowY);
    x += lw;
  }
  ctx.restore();
}

export function resolveShutdownCountdownHudData(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
  mainText: string,
  subText = '',
) {
  const info = resolveShutdownCountdownValues(ctx);
  const label = mainText.trim() || info.labelText;
  const sub =
    subText.trim() ||
    (info.targetText && info.targetText !== '–' ? `bis ${info.targetText}` : '');
  const accent = info.urgent ? '#ef4444' : layer.style.accent_color || '#f59e0b';
  const dotColor = info.active || ctx.sample || ctx.forceVisibleInStudio ? accent : '#64748b';
  const key = `${info.active ? 1 : 0}|${info.remainingText}|${label}|${sub}|${info.urgent ? 1 : 0}|${Math.round(info.ratio * 40)}|${accent}`;
  return {
    active: info.active,
    remainingText: info.remainingText,
    label,
    sub,
    ratio: info.ratio,
    urgent: info.urgent,
    accent,
    dotColor,
    key,
  };
}

export function drawShutdownCountdownHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: ReturnType<typeof resolveShutdownCountdownHudData>,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.max(10, Math.min(style.padding, Math.floor(w / 4)));
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const subColor = rgba(parseColor(style.subtext_color, { r: 226, g: 232, b: 240, a: 0.82 }));
  const accentRgba = rgba(parseColor(data.accent, { r: 245, g: 158, b: 11, a: 1 }));
  const dotRgba = rgba(parseColor(data.dotColor, { r: 245, g: 158, b: 11, a: 1 }));
  const trackRgba = rgba(parseColor(style.track_color, { r: 255, g: 255, b: 255, a: 0.14 }));

  const compact = h <= 52;
  const labelSize = Math.max(9, Math.min(style.subtext_size || 13, compact ? 13 : 16));
  const timerSize = Math.max(14, Math.min(style.font_size || 24, compact ? Math.round(h * 0.56) : Math.round(h * 0.44)));

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  if (compact) {
    const cy = (h - 4) / 2;
    const dotR = Math.max(3, Math.round(timerSize * 0.2));
    let x = padX;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(x + dotR, cy, dotR, 0, Math.PI * 2);
    ctx.fill();
    x += dotR * 2 + 8;

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${labelSize}px ${font}`;
    ctx.fillStyle = subColor;
    const timerW = Math.max(56, Math.ceil(timerSize * 3.6));
    const maxLabelW = Math.max(24, w - x - timerW - padX * 1.5);
    ctx.fillText(truncateHudText(ctx, data.label.toUpperCase(), maxLabelW), x, cy);

    ctx.font = `700 ${timerSize}px ${font}`;
    ctx.fillStyle = data.urgent ? accentRgba : mainColor;
    ctx.textAlign = 'right';
    ctx.fillText(data.remainingText, w - padX, cy);
  } else {
    const topY = Math.max(10, Math.round(h * 0.25));
    const bottomY = Math.round(h * 0.63);
    const dotR = Math.max(3, Math.round(labelSize * 0.28));
    let x = padX;
    ctx.fillStyle = dotRgba;
    ctx.beginPath();
    ctx.arc(x + dotR, topY, dotR, 0, Math.PI * 2);
    ctx.fill();
    x += dotR * 2 + 7;

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${labelSize}px ${font}`;
    ctx.fillStyle = subColor;
    const subReserve = data.sub ? Math.min(w * 0.36, 120) : 0;
    ctx.fillText(truncateHudText(ctx, data.label.toUpperCase(), Math.max(30, w - x - padX - subReserve)), x, topY);

    if (data.sub) {
      ctx.font = `600 ${Math.max(9, labelSize - 1)}px ${font}`;
      ctx.fillStyle = subColor;
      ctx.textAlign = 'right';
      ctx.fillText(truncateHudText(ctx, data.sub, subReserve), w - padX, topY);
    }

    ctx.font = `700 ${timerSize}px ${font}`;
    ctx.fillStyle = data.urgent ? accentRgba : mainColor;
    ctx.textAlign = 'left';
    ctx.fillText(data.remainingText, padX, bottomY);
  }

  // Bottom progress bar
  const barH = 4;
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = trackRgba;
  ctx.fillRect(0, h - barH, w, barH);
  const fillW = Math.round(w * Math.max(0, Math.min(1, data.ratio)));
  if (fillW > 0) {
    ctx.fillStyle = accentRgba;
    ctx.fillRect(0, h - barH, fillW, barH);
  }
  ctx.restore();
}

export function resolveChatMessagesForLayer(
  layer: OverlayLayer,
  ctx: LayerRenderContext,
): readonly ChatMessage[] {
  const incoming = ctx.chatMessages ?? [];
  if (incoming.length > 0) return incoming.slice(-Math.max(1, layer.chat_max_lines));
  if (ctx.sample || ctx.forceVisibleInStudio) {
    return SAMPLE_MESSAGES.slice(-Math.max(1, layer.chat_max_lines));
  }
  return [];
}

export function drawChatLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  messages: readonly ChatMessage[],
  statsLabel: string | null,
): void {
  renderStandardChatPanel(ctx, w, h, messages, {
    style: layer.chat_style,
    fontSize: Math.max(10, layer.style.font_size),
    fontColor: layer.style.text_color,
    boxColor: layer.style.bg_color,
    bubbleOpacity: 1,
    maxLines: layer.chat_max_lines,
    showTimestamps: layer.chat_show_timestamps,
    showTiers: layer.chat_show_tiers,
    showStats: layer.chat_show_stats,
    nameColors: layer.chat_name_colors,
    padding: Math.max(4, Math.min(24, layer.style.padding || 12)),
    borderRadius: layer.style.border_radius,
    borderColor: layer.style.border_color,
    borderWidth: layer.style.border_width,
    statsLabel,
  });
}

export function drawGiftAlertLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  ctxData: LayerRenderContext,
  active: ActiveGiftAlert,
): void {
  const iconUrl = active.event.gift_icon_url;
  drawGiftAlertCard(ctx, {
    width: ctxData.width,
    height: ctxData.height,
    nowMs: ctxData.nowMs,
    icon: iconUrl ? (ctxData.resolveGiftIcon?.(iconUrl) ?? null) : null,
    sample: Boolean(ctxData.forceVisibleInStudio && !ctxData.activeGiftAlert),
    active,
    rect: {
      x: 0,
      y: 0,
      width: w,
      height: h,
      radius: layer.style.border_radius,
      padding: layer.style.padding,
    },
    config: {
      enabled: true,
      min_coins: layer.gift_min_coins,
      duration_ms: layer.gift_duration_ms,
      combo_window_ms: layer.gift_combo_window_ms,
      position: 'top-right',
      offset_x: 0,
      offset_y: 0,
      width: w,
      font_size: layer.style.font_size,
      margin: 0,
      bg_color: layer.style.bg_color,
      border_color: layer.style.border_color,
      accent_color: layer.style.accent_color,
      text_color: layer.style.text_color,
      glow_color: layer.style.glow_color,
      show_icon: layer.gift_show_icon,
      match_all_streamers: layer.gift_match_all_streamers,
      animation: layer.gift_animation,
      template: layer.text.trim() || DEFAULT_GIFT_ALERT_TEMPLATE,
      soundboard_sound_id: layer.gift_soundboard_sound_id,
    },
  });
}

const WOW_CLASS_ID_COLORS: Record<number, string> = {
  1: '#C69B6D', // Warrior
  2: '#F48CBA', // Paladin
  3: '#AAD372', // Hunter
  4: '#FFF468', // Rogue
  5: '#F0EBE0', // Priest
  6: '#C41E3A', // Death Knight
  7: '#0070DD', // Shaman
  8: '#3FC7EB', // Mage
  9: '#8788EE', // Warlock
  10: '#00FF98', // Monk
  11: '#FF7C0A', // Druid
  12: '#A330C9', // Demon Hunter
  13: '#33937F', // Evoker
};

function resolveWowClassColor(ch: BlizzardCharacterData, fallback: string): string {
  if (ch.class_id && WOW_CLASS_ID_COLORS[ch.class_id]) {
    return WOW_CLASS_ID_COLORS[ch.class_id]!;
  }
  const lower = (ch.class_name ?? '').toLowerCase();
  if (lower.includes('krieger') || lower.includes('warrior')) return WOW_CLASS_ID_COLORS[1]!;
  if (lower.includes('paladin')) return WOW_CLASS_ID_COLORS[2]!;
  if (lower.includes('jäger') || lower.includes('hunter')) return WOW_CLASS_ID_COLORS[3]!;
  if (lower.includes('schurke') || lower.includes('rogue')) return WOW_CLASS_ID_COLORS[4]!;
  if (lower.includes('priester') || lower.includes('priest')) return WOW_CLASS_ID_COLORS[5]!;
  if (lower.includes('todesritter') || lower.includes('death knight')) return WOW_CLASS_ID_COLORS[6]!;
  if (lower.includes('schamane') || lower.includes('shaman')) return WOW_CLASS_ID_COLORS[7]!;
  if (lower.includes('magier') || lower.includes('mage')) return WOW_CLASS_ID_COLORS[8]!;
  if (lower.includes('hexenmeister') || lower.includes('warlock')) return WOW_CLASS_ID_COLORS[9]!;
  if (lower.includes('mönch') || lower.includes('monk')) return WOW_CLASS_ID_COLORS[10]!;
  if (lower.includes('druide') || lower.includes('druid')) return WOW_CLASS_ID_COLORS[11]!;
  return fallback;
}

export interface WowHudData {
  key: string;
  character: BlizzardCharacterData | null;
  statusMessage: string | null;
  stale: boolean;
  portraitImage: Canvas | Image | null;
}

export function resolveWowHudData(layer: OverlayLayer, ctx: LayerRenderContext): WowHudData {
  const ch = resolveWowCharacter(ctx);
  if (!ch) {
    const status = ctx.blizzard?.status ?? 'disabled';
    const statusMessage =
      status === 'disabled'
        ? 'WoW Forever API: Aus'
        : ctx.blizzard?.error || 'WoW Forever: Warte auf Charakterdaten…';
    return {
      key: `empty:${status}:${statusMessage}:${layer.style.font_size}:${layer.style.accent_color}`,
      character: null,
      statusMessage,
      stale: false,
      portraitImage: null,
    };
  }
  const s = ch.stats;
  const stale = Boolean(ctx.blizzard?.stale);
  const showPortrait = layer.wow_show_portrait !== false;
  const showExtra = layer.wow_show_extra !== false;
  const portraitUrl = showPortrait ? (ch.avatar_url ?? ch.bust_url ?? ch.render_url) : null;
  const portraitImage = portraitUrl ? (ctx.resolveRemoteImage?.(portraitUrl) ?? null) : null;
  const key = [
    ch.full_name,
    ch.level,
    ch.class_name,
    ch.class_id,
    ch.spec,
    ch.talents,
    ch.race,
    ch.guild,
    ch.ruleset,
    ch.title,
    ch.professions_summary,
    ch.weapon,
    ch.gear_summary,
    ch.equipped_ilvl,
    ch.average_ilvl,
    s.health,
    s.power,
    s.power_type,
    s.stamina,
    s.strength,
    s.agility,
    s.intellect,
    s.armor,
    s.crit_pct,
    s.haste_pct,
    stale ? 1 : 0,
    showPortrait ? 1 : 0,
    showExtra ? 1 : 0,
    portraitUrl ?? '',
    portraitImage ? 1 : 0,
    layer.style.font_size,
    layer.style.accent_color,
  ].join('|');
  return { key, character: ch, statusMessage: null, stale, portraitImage };
}

export function drawWowHud(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: WowHudData,
): void {
  const { style } = layer;
  const font = overlayFontFamily();
  const padX = Math.min(style.padding, Math.floor(w / 4));
  const mainColor = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
  const accentColor = parseColor(style.accent_color, { r: 245, g: 158, b: 11, a: 1 });
  const accentRgba = rgba(accentColor);

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2)));
  ctx.clip();
  applyHudTextShadow(ctx, layer);

  const ch = data.character;
  if (!ch) {
    const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.48)));
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `600 ${fontSize}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.fillText(truncateHudText(ctx, data.statusMessage ?? 'WoW Forever', Math.max(20, w - padX * 2)), padX, h / 2);
    ctx.restore();
    return;
  }

  const classColor = resolveWowClassColor(ch, accentRgba);
  const ilvl = ch.equipped_ilvl ?? ch.average_ilvl;

  // Compact single-line HUD strip for shallow heights (< 68px)
  if (h < 68) {
    const cy = h / 2;
    const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.52)));
    let x = Math.max(8, padX);
    if (data.portraitImage && data.portraitImage.width > 0 && data.portraitImage.height > 0) {
      const avatarR = Math.max(10, Math.round(h * 0.34));
      const cx = x + avatarR;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, avatarR, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(data.portraitImage, cx - avatarR, cy - avatarR, avatarR * 2, avatarR * 2);
      ctx.restore();
      ctx.strokeStyle = classColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, avatarR, 0, Math.PI * 2);
      ctx.stroke();
      x += avatarR * 2 + 8;
    } else {
      const dotR = Math.max(3, Math.round(fontSize * 0.22));
      ctx.fillStyle = classColor;
      ctx.beginPath();
      ctx.arc(x + dotR, cy, dotR, 0, Math.PI * 2);
      ctx.fill();
      x += dotR * 2 + 8;
    }

    const parts: string[] = [ch.full_name];
    if (ch.level !== null) parts.push(`Lv.${formatNumberDe(ch.level)}`);
    if (ch.class_name) parts.push(ch.class_name);
    if (ilvl !== null) parts.push(`iLvl ${formatNumberDe(ilvl)}`);
    if (ch.stats.health !== null) parts.push(`HP ${formatNumberDe(ch.stats.health)}`);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${fontSize}px ${font}`;
    ctx.fillStyle = mainColor;
    ctx.fillText(truncateHudText(ctx, parts.join(' · '), Math.max(20, w - x - padX)), x, cy);
    ctx.restore();
    return;
  }

  // Multi-row WoW Forever character card
  const titleFont = Math.max(12, Math.min(style.font_size, Math.round(h * 0.22)));
  const metaFont = Math.max(10, Math.round(titleFont * 0.78));
  const statFont = Math.max(10, Math.round(titleFont * 0.8));
  const topY = Math.max(8, Math.round(h * 0.14));

  let textLeft = padX + 10;
  let portraitBottomY = topY;
  if (data.portraitImage && data.portraitImage.width > 0 && data.portraitImage.height > 0) {
    const pSize = Math.max(32, Math.min(68, Math.round(h * 0.68), Math.round(w * 0.24)));
    ctx.save();
    roundedRect(ctx, padX, topY, pSize, pSize, Math.min(8, Math.round(pSize / 6)));
    ctx.clip();
    const scale = Math.max(pSize / data.portraitImage.width, pSize / data.portraitImage.height);
    const dw = Math.max(1, Math.round(data.portraitImage.width * scale));
    const dh = Math.max(1, Math.round(data.portraitImage.height * scale));
    ctx.drawImage(
      data.portraitImage,
      padX + Math.round((pSize - dw) / 2),
      topY + Math.round((pSize - dh) / 2),
      dw,
      dh,
    );
    ctx.restore();
    ctx.strokeStyle = classColor;
    ctx.lineWidth = 1.5;
    roundedRect(ctx, padX, topY, pSize, pSize, Math.min(8, Math.round(pSize / 6)));
    ctx.stroke();
    textLeft = padX + pSize + 10;
    portraitBottomY = topY + pSize;
  } else {
    // Class accent bar on the left inside the card
    ctx.fillStyle = classColor;
    roundedRect(ctx, padX, topY + 2, 3, Math.max(14, titleFont + 2), 1.5);
    ctx.fill();
  }

  let rightEdge = w - padX;

  if (ilvl !== null) {
    const ilvlText = `iLvl ${formatNumberDe(ilvl)}`;
    ctx.font = `700 ${metaFont}px ${font}`;
    const badgeW = Math.ceil(ctx.measureText(ilvlText).width + 12);
    const badgeH = Math.max(16, metaFont + 6);
    const badgeX = w - padX - badgeW;
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    roundedRect(ctx, badgeX, topY, badgeW, badgeH, 4);
    ctx.fill();
    ctx.fillStyle = accentRgba;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(ilvlText, badgeX + badgeW / 2, topY + badgeH / 2);
    rightEdge = badgeX - 8;
  }

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = `700 ${titleFont}px ${font}`;
  ctx.fillStyle = classColor;
  const headerName = ch.level !== null ? `${ch.full_name} · Lv.${formatNumberDe(ch.level)}` : ch.full_name;
  ctx.fillText(truncateHudText(ctx, headerName, Math.max(30, rightEdge - textLeft)), textLeft, topY);

  const specLabel =
    ch.spec && ch.talents && ch.talents !== ch.spec
      ? `${ch.spec} (${ch.talents})`
      : (ch.spec ?? ch.talents);
  const subParts = [ch.race, ch.class_name, specLabel, ch.guild ? `<${ch.guild}>` : null, ch.ruleset].filter(
    (part): part is string => Boolean(part),
  );
  const subY = topY + titleFont + 4;
  if (subParts.length > 0 && subY + metaFont < h - 8) {
    ctx.font = `600 ${metaFont}px ${font}`;
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.fillText(
      truncateHudText(ctx, subParts.join(' · '), Math.max(30, w - textLeft - padX)),
      textLeft,
      subY,
    );
  }

  const showExtra = layer.wow_show_extra !== false;
  const extraParts: string[] = [];
  if (showExtra) {
    if (ch.title) extraParts.push(ch.title);
    if (ch.weapon) extraParts.push(`Waffe: ${ch.weapon}`);
    if (ch.professions_summary) extraParts.push(ch.professions_summary);
  }
  const extraFont = Math.max(9, Math.round(metaFont * 0.92));
  const extraY = subY + metaFont + 4;
  const canShowExtra = extraParts.length > 0 && h >= 112 && extraY + extraFont + statFont + 10 < h;
  if (canShowExtra) {
    ctx.font = `500 ${extraFont}px ${font}`;
    ctx.fillStyle = 'rgba(203,213,225,0.78)';
    const extraLeft = extraY < portraitBottomY + 2 ? textLeft : padX;
    ctx.fillText(
      truncateHudText(ctx, extraParts.join(' · '), Math.max(30, w - extraLeft - padX)),
      extraLeft,
      extraY,
    );
  }

  // Primary stats row
  const statItems: Array<{ label: string; value: string; color: string }> = [];
  if (ch.stats.health !== null) {
    statItems.push({ label: 'HP', value: formatNumberDe(ch.stats.health), color: '#4ade80' });
  }
  if (ch.stats.power !== null) {
    statItems.push({
      label: ch.stats.power_type || 'Ress.',
      value: formatNumberDe(ch.stats.power),
      color: '#60a5fa',
    });
  }
  const primaryAttr =
    ch.stats.strength !== null &&
    (ch.stats.agility === null || ch.stats.strength >= ch.stats.agility) &&
    (ch.stats.intellect === null || ch.stats.strength >= ch.stats.intellect)
      ? { label: 'STR', val: ch.stats.strength }
      : ch.stats.agility !== null && (ch.stats.intellect === null || ch.stats.agility >= ch.stats.intellect)
        ? { label: 'AGI', val: ch.stats.agility }
        : ch.stats.intellect !== null
          ? { label: 'INT', val: ch.stats.intellect }
          : null;
  if (primaryAttr) {
    statItems.push({ label: primaryAttr.label, value: formatNumberDe(primaryAttr.val), color: mainColor });
  }
  if (ch.stats.stamina !== null) {
    statItems.push({ label: 'AUS', value: formatNumberDe(ch.stats.stamina), color: mainColor });
  }
  if (ch.stats.armor !== null) {
    statItems.push({ label: 'RÜS', value: formatNumberDe(ch.stats.armor), color: mainColor });
  }
  if (ch.stats.crit_pct !== null) {
    statItems.push({
      label: 'KRIT',
      value: `${ch.stats.crit_pct.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`,
      color: accentRgba,
    });
  }

  const statAnchorY = canShowExtra ? extraY + extraFont + 6 : subY + metaFont + 8;
  const statY = Math.max(statAnchorY, h - statFont - Math.max(10, Math.round(h * 0.14)));
  if (statItems.length > 0 && statY + statFont <= h - 4) {
    let sx = statY < portraitBottomY + 4 ? textLeft : padX;
    const maxStatX = w - padX;
    for (const item of statItems) {
      const labelText = `${item.label} `;
      const valText = item.value;
      ctx.font = `600 ${Math.max(9, Math.round(statFont * 0.85))}px ${font}`;
      const lw = ctx.measureText(labelText).width;
      ctx.font = `700 ${statFont}px ${font}`;
      const vw = ctx.measureText(valText).width;
      if (sx + lw + vw > maxStatX) break;

      ctx.font = `600 ${Math.max(9, Math.round(statFont * 0.85))}px ${font}`;
      ctx.fillStyle = 'rgba(255,255,255,0.52)';
      ctx.fillText(labelText, sx, statY + 1);
      sx += lw;

      ctx.font = `700 ${statFont}px ${font}`;
      ctx.fillStyle = item.color;
      ctx.fillText(valText, sx, statY);
      sx += vw + 12;
    }
  }
  ctx.restore();
}

export interface WowModelData {
  key: string;
  character: BlizzardCharacterData | null;
  image: Canvas | Image | null;
  imageUrl: string | null;
  statusMessage: string | null;
}

export function resolveWowModelUrl(
  ch: BlizzardCharacterData | null,
  variant: OverlayLayer['wow_media_variant'],
): string | null {
  if (!ch) return null;
  if (variant === 'avatar') return ch.avatar_url ?? ch.bust_url ?? ch.render_url;
  if (variant === 'bust') return ch.bust_url ?? ch.render_url ?? ch.avatar_url;
  return ch.render_url ?? ch.bust_url ?? ch.avatar_url;
}

export function resolveWowModelData(layer: OverlayLayer, ctx: LayerRenderContext): WowModelData {
  const ch = resolveWowCharacter(ctx);
  const variant = layer.wow_media_variant ?? 'render';
  const imageUrl = resolveWowModelUrl(ch, variant);
  const image = imageUrl ? (ctx.resolveRemoteImage?.(imageUrl) ?? null) : null;
  const status = ctx.blizzard?.status ?? 'disabled';
  const statusMessage = ch
    ? imageUrl
      ? `${ch.full_name} · Modell`
      : `${ch.full_name} · kein Bild`
    : status === 'disabled'
      ? 'WoW Charakter-Modell (API Aus)'
      : ctx.blizzard?.error || 'WoW Charakter-Modell';
  const key = [
    ch?.full_name ?? '',
    variant,
    imageUrl ?? '',
    image ? 1 : 0,
    layer.wow_flip_x ? 1 : 0,
    layer.media_fit ?? 'contain',
    status,
    statusMessage,
  ].join('|');
  return { key, character: ch, image, imageUrl, statusMessage };
}

export function drawWowModelLayer(
  ctx: SKRSContext2D,
  w: number,
  h: number,
  layer: OverlayLayer,
  data: WowModelData,
  mainText: string,
  studioPlaceholder: boolean,
): void {
  const { style } = layer;
  const radius = Math.max(0, Math.min(style.border_radius, Math.min(w, h) / 2));
  const pad = Math.min(style.padding, Math.floor(Math.min(w, h) / 4));
  const innerW = Math.max(8, w - pad * 2);
  const innerH = Math.max(8, h - pad * 2);
  const accentColor = rgba(parseColor(style.accent_color, { r: 245, g: 158, b: 11, a: 1 }));
  const classColor = data.character ? resolveWowClassColor(data.character, accentColor) : accentColor;

  ctx.save();
  roundedRect(ctx, 0, 0, w, h, radius);
  ctx.clip();

  const img = data.image;
  if (img && img.width > 0 && img.height > 0) {
    const fit = layer.media_fit ?? 'contain';
    let drawX = pad;
    let drawY = pad;
    let drawW = innerW;
    let drawH = innerH;

    if (fit === 'contain') {
      const scale = Math.min(innerW / img.width, innerH / img.height);
      drawW = Math.max(1, Math.round(img.width * scale));
      drawH = Math.max(1, Math.round(img.height * scale));
      drawX = pad + Math.round((innerW - drawW) / 2);
      drawY = pad + Math.round((innerH - drawH) / 2);
    } else if (fit === 'cover') {
      const scale = Math.max(innerW / img.width, innerH / img.height);
      drawW = Math.max(1, Math.round(img.width * scale));
      drawH = Math.max(1, Math.round(img.height * scale));
      drawX = pad + Math.round((innerW - drawW) / 2);
      drawY = pad + Math.round((innerH - drawH) / 2);
    }

    if (layer.wow_flip_x) {
      ctx.save();
      ctx.translate(drawX + drawW / 2, drawY + drawH / 2);
      ctx.scale(-1, 1);
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(img, drawX, drawY, drawW, drawH);
    }
  } else if (studioPlaceholder) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = classColor;
    ctx.lineWidth = 2;
    roundedRect(ctx, 4, 4, Math.max(8, w - 8), Math.max(8, h - 8), Math.max(0, radius - 3));
    ctx.stroke();
    ctx.restore();

    const font = overlayFontFamily();
    const labelFont = Math.max(11, Math.min(16, Math.round(Math.min(w, h) * 0.11)));
    ctx.font = `700 ${labelFont}px ${font}`;
    ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      truncateHudText(ctx, data.character ? `${data.character.full_name} · Modell` : 'WoW Charakter-Modell', Math.max(24, w - 16)),
      Math.round(w / 2),
      Math.round(h / 2),
    );
  }

  const caption = mainText.trim();
  if (caption && (img || studioPlaceholder)) {
    const font = overlayFontFamily();
    const fontSize = Math.max(10, Math.min(style.font_size, Math.round(h * 0.16)));
    ctx.font = `700 ${fontSize}px ${font}`;
    const padPillX = Math.max(8, Math.round(fontSize * 0.55));
    const pillH = Math.round(fontSize * 1.45);
    const pillW = Math.min(w - 12, Math.ceil(ctx.measureText(caption).width + padPillX * 2));
    const pillX = Math.round((w - pillW) / 2);
    const pillY = Math.max(4, h - pillH - 6);
    roundedRect(ctx, pillX, pillY, pillW, pillH, Math.min(8, Math.round(pillH / 2)));
    ctx.fillStyle = 'rgba(8, 12, 20, 0.82)';
    ctx.fill();
    ctx.fillStyle = rgba(parseColor(style.text_color, { r: 255, g: 255, b: 255, a: 1 }));
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(caption, pillX + pillW / 2, pillY + pillH / 2, pillW - padPillX);
  }
  ctx.restore();
}
