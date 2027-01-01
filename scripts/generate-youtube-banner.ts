import { writeFileSync } from 'node:fs';
import { createCanvas, Path2D } from '@napi-rs/canvas';
import { COBALT, drawRelayMark, drawSlateBackground } from '../src/core/overlays/slate-art.js';

const banner = createCanvas(2560, 1440);
const ctx = banner.getContext('2d');
drawSlateBackground(ctx, banner.width, banner.height);

// Carry the diagonal folds into the shallow desktop and mobile crops.
const band = new Path2D('M0 508H252L628 884H894L1022 1012H574L198 636H0Z');
for (const flip of [false, true]) {
  ctx.save();
  if (flip) {
    ctx.translate(banner.width, banner.height);
    ctx.rotate(Math.PI);
  }
  const ink = ctx.createLinearGradient(0, 0, 1000, 0);
  ink.addColorStop(0, '#204889');
  ink.addColorStop(1, 'rgba(59,130,246,0.04)');
  ctx.fillStyle = ink;
  ctx.fill(band);
  ctx.strokeStyle = 'rgba(59,130,246,0.4)';
  ctx.lineWidth = 2;
  ctx.stroke(band);
  ctx.fillStyle = COBALT;
  ctx.fill(new Path2D('M0 508H252L430 686H414L248 520H0Z'));
  ctx.restore();
}

// Vector lettering keeps the lockup independent of installed fonts. The full
// mark and wordmark fit inside the central 1235 × 338 px even before scaling.
ctx.translate(banner.width / 2, banner.height / 2);
drawRelayMark(ctx, -437, 0, 300);
ctx.translate(-210, -75);
ctx.fillStyle = '#f1f5f9';
const letters: [number, string][] = [
  [0, 'M0 150V0H118L146 28V82L121 107H114L152 150H97L61 108H44V150Z M44 36V73H94L102 65V44L94 36Z'],
  [174, 'M0 0H130V35H44V58H120V91H44V115H130V150H0Z'],
  [332, 'M0 0H44V112H112V150H0Z'],
  [460, 'M0 150L65 0H117L182 150H134L123 123H57L46 150Z M71 88H109L90 41Z'],
  [623, 'M0 0H52L87 58L123 0H174L109 98V150H65V98Z'],
];
for (const [x, path] of letters) {
  ctx.save();
  ctx.translate(x, 0);
  ctx.fill(new Path2D(path), 'evenodd');
  ctx.restore();
}
writeFileSync(
  new URL('../assets/relay-youtube-banner.png', import.meta.url),
  banner.toBuffer('image/png'),
);
