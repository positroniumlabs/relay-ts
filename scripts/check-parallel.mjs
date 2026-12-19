#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

const tasks = [
  { name: 'typecheck', script: 'typecheck' },
  { name: 'typecheck:web', script: 'typecheck:web' },
  { name: 'lint', script: 'lint' },
  { name: 'openapi:check', script: 'openapi:check' },
  { name: 'api:types:check', script: 'api:types:check' },
  { name: 'test', script: 'test' },
];

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const overallStart = performance.now();

function runTask(task) {
  return new Promise((resolve) => {
    const start = performance.now();
    const child = spawn(npmBin, ['run', task.script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => chunks.push(chunk));
    child.on('close', (code) => {
      const durationSec = ((performance.now() - start) / 1000).toFixed(2);
      const output = Buffer.concat(chunks).toString('utf8').trim();
      if (code === 0) {
        console.log(`✓ ${task.name} (${durationSec}s)`);
      } else {
        console.error(`\n✗ ${task.name} fehlgeschlagen (${durationSec}s, exit ${code}):`);
        if (output) console.error(output);
      }
      resolve({ name: task.name, code: code ?? 1, output, durationSec });
    });
  });
}

const results = await Promise.all(tasks.map(runTask));
const totalSec = ((performance.now() - overallStart) / 1000).toFixed(2);
const failed = results.filter((r) => r.code !== 0);

if (failed.length > 0) {
  console.error(`\n${failed.length} Check(s) fehlgeschlagen nach ${totalSec}s.`);
  process.exit(1);
}

const testResult = results.find((r) => r.name === 'test');
if (testResult?.output) {
  const summaryLines = testResult.output
    .split('\n')
    .filter((line) => /Test Files|Tests\s+\d+|Duration/.test(line))
    .slice(-3);
  if (summaryLines.length > 0) {
    console.log(summaryLines.join('\n'));
  }
}

console.log(`✓ Alle Checks bestanden in ${totalSec}s.`);
