import { createCanvas } from '@napi-rs/canvas';
import { computeBattleSplit, type BattleState } from './battle-state.js';
import { formatBattleTimer } from './battle-controller.js';

export interface BattleRenderOptions {
  width?: number;
  height?: number;
  leftColor?: string;
  rightColor?: string;
  textColor?: string;
  bgColor?: string;
}

const DEFAULTS: Required<BattleRenderOptions> = {
  width: 680,
  height: 84,
  leftColor: '#3b82f6',
  rightColor: '#ef4444',
  textColor: '#f8fafc',
  bgColor: 'rgba(15, 23, 42, 0.88)',
};

/**
 * Renders a crisp Industrial-Broadcast VS progress bar for an active TikTok
 * Battle / Match (#119) as a PNG buffer. Returns `null` when inactive.
 */
export function renderBattleOverlayPng(
  state: BattleState,
  options: BattleRenderOptions = {},
): Buffer | null {
  if (!state.active || (!state.left && !state.right)) return null;

  const opts = { ...DEFAULTS, ...options };
  const canvas = createCanvas(opts.width, opts.height);
  const ctx = canvas.getContext('2d');

  const { leftPct } = computeBattleSplit(state);
  const leftName = state.left?.name ?? 'Team A';
  const rightName = state.right?.name ?? 'Team B';
  const leftScore = Math.max(0, state.left?.score ?? 0);
  const rightScore = Math.max(0, state.right?.score ?? 0);

  // Outer card background (3px industrial radius)
  const r = 3;
  ctx.fillStyle = opts.bgColor;
  ctx.beginPath();
  ctx.roundRect(0, 0, opts.width, opts.height, r);
  ctx.fill();

  const padX = 16;
  const barY = 42;
  const barH = 22;
  const barW = opts.width - padX * 2;
  const splitX = padX + Math.round((barW * leftPct) / 100);

  // Labels row
  ctx.font = 'bold 16px sans-serif';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = opts.textColor;
  ctx.textAlign = 'left';
  ctx.fillText(`${leftName} · ${leftScore.toLocaleString('de-DE')}`, padX, 22);

  ctx.textAlign = 'right';
  ctx.fillText(`${rightScore.toLocaleString('de-DE')} · ${rightName}`, opts.width - padX, 22);

  // Progress bar segments
  ctx.fillStyle = opts.leftColor;
  ctx.fillRect(padX, barY, Math.max(0, splitX - padX), barH);

  ctx.fillStyle = opts.rightColor;
  ctx.fillRect(splitX, barY, Math.max(0, padX + barW - splitX), barH);

  // Center VS divider
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(splitX - 1, barY - 2, 2, barH + 4);

  // Timer badge centered at top
  const timerText = formatBattleTimer(state.remainingSeconds);
  ctx.font = 'bold 13px monospace';
  const badgeW = 64;
  const badgeH = 20;
  const badgeX = Math.round((opts.width - badgeW) / 2);
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.roundRect(badgeX, 12, badgeW, badgeH, 3);
  ctx.fill();
  ctx.fillStyle = opts.textColor;
  ctx.textAlign = 'center';
  ctx.fillText(timerText, opts.width / 2, 22);

  return canvas.toBuffer('image/png');
}
