import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { drawRelayMark } from '../src/core/overlays/slate-art.js';
import { renderSlatePng, type SlateRenderOptions } from '../src/core/overlays/slate-renderer.js';

const output = resolve('src/web/public/slates');
mkdirSync(output, { recursive: true });

const mark = createCanvas(2400, 1560);
drawRelayMark(mark.getContext('2d'), mark.width / 2, mark.height / 2, mark.width);
writeFileSync(join(output, '..', 'relay-logo-transparent.png'), mark.toBuffer('image/png'));

function generate(
  screen: SlateRenderOptions['screen'],
  vertical: boolean,
  style: SlateRenderOptions['style'] = 'default',
): void {
  const [width, height] = vertical ? [720, 1280] : [1280, 720];
  const variant = style === 'default' ? (vertical ? 'vertical' : 'horizontal') : style;
  const stem = `relay-${screen === 'neutral' ? 'slate' : screen}-${variant}-${width}x${height}`;
  const path = join(output, stem);
  const png = renderSlatePng({ screen, width, height, style, text: '', subtext: '' });
  writeFileSync(`${path}.png`, png);
  console.log(`Generated ${stem}.png`);

  if (screen !== 'pause' || style === 'minimal') return;
  execFileSync('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-loop',
    '1',
    '-i',
    `${path}.png`,
    '-f',
    'lavfi',
    '-i',
    'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-t',
    '5',
    '-vf',
    'fps=25,format=yuv420p',
    '-c:v',
    'libx264',
    '-tune',
    'stillimage',
    '-crf',
    '18',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    `${path}.mp4`,
  ]);
  console.log(`Generated ${stem}.mp4`);
}

for (const vertical of [false, true]) {
  generate('neutral', vertical);
  generate('startup', vertical);
  generate('pause', vertical);
}
for (const style of ['studio', 'minimal', 'cyber'] as const) {
  generate('pause', false, style);
}
