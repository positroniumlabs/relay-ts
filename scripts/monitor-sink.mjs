#!/usr/bin/env node
/* global process, console, setInterval, clearInterval */
/**
 * Live monitor for the RELAY YouTube sink & source switching.
 *
 * Samples every second:
 *  - Physical RTMP socket upload rate (Mbit/s), Send-Q and RTT via `ss -tinp`
 *  - Relay -> Sink input rate (Mbit/s) on 127.0.0.1:19351
 *  - Active source & sink ffmpeg processes (PID, target -b:v, -output_ts_offset)
 *  - Correlated switch/error/silence events from `journalctl -u relay -f`
 *
 * Usage:
 *   /opt/node22/bin/node scripts/monitor-sink.mjs [--out logs/sink-monitor.jsonl] [--interval 1000] [--no-journal]
 */

import { execFile, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const opts = {
    out: resolve(process.cwd(), 'logs/sink-monitor.jsonl'),
    intervalMs: 1000,
    journal: true,
    service: 'relay',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      opts.out = resolve(process.cwd(), argv[++i]);
    } else if (arg === '--interval' && argv[i + 1]) {
      opts.intervalMs = Math.max(250, Number(argv[++i]) || 1000);
    } else if (arg === '--service' && argv[i + 1]) {
      opts.service = argv[++i];
    } else if (arg === '--no-journal') {
      opts.journal = false;
    }
  }
  return opts;
}

async function findFfmpegProcesses() {
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,args='], { maxBuffer: 4 * 1024 * 1024 });
    const result = { sink: null, source: null };
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line || !line.includes('ffmpeg')) continue;
      const space = line.indexOf(' ');
      if (space <= 0) continue;
      const pid = Number(line.slice(0, space));
      const args = line.slice(space + 1);
      if (!Number.isFinite(pid)) continue;
      if (args.includes('rtmp://') || args.includes('rtmps://')) {
        const bvMatch = /-b:v\s+(\d+)k/.exec(args);
        result.sink = {
          pid,
          targetVideoKbps: bvMatch ? Number(bvMatch[1]) : null,
        };
      } else if (args.includes('tcp://127.0.0.1:19350')) {
        const offMatch = /-output_ts_offset\s+([\d.]+)/.exec(args);
        result.source = {
          pid,
          tsOffset: offMatch ? Number(offMatch[1]) : 0,
        };
      }
    }
    return result;
  } catch {
    return { sink: null, source: null };
  }
}

async function readSockets() {
  try {
    const { stdout } = await execFileAsync('ss', ['-tinp'], { maxBuffer: 4 * 1024 * 1024 });
    const lines = stdout.split('\n');
    const sockets = [];
    for (let i = 0; i < lines.length; i += 1) {
      const header = lines[i];
      if (!header.startsWith('ESTAB')) continue;
      const detail = lines[i + 1] ?? '';
      const cols = header.trim().split(/\s+/);
      const sendQ = Number(cols[2]) || 0;
      const local = cols[3] ?? '';
      const peer = cols[4] ?? '';
      const pidMatch = /pid=(\d+)/.exec(header);
      const pid = pidMatch ? Number(pidMatch[1]) : null;
      const bytesSentMatch = /bytes_sent:(\d+)/.exec(detail);
      const bytesRecvMatch = /bytes_received:(\d+)/.exec(detail);
      const rttMatch = /rtt:([\d.]+)/.exec(detail);
      const deliveryMatch = /delivery_rate\s+(\d+)bps/.exec(detail);
      sockets.push({
        pid,
        local,
        peer,
        sendQ,
        bytesSent: bytesSentMatch ? Number(bytesSentMatch[1]) : null,
        bytesRecv: bytesRecvMatch ? Number(bytesRecvMatch[1]) : null,
        rttMs: rttMatch ? Number(rttMatch[1]) : null,
        deliveryMbps: deliveryMatch ? Number(deliveryMatch[1]) / 1e6 : null,
      });
    }
    return sockets;
  } catch {
    return [];
  }
}

function isRelevantJournalEvent(parsed) {
  const msg = String(parsed.msg ?? '');
  if (
    msg.includes('Stream gestartet') ||
    msg.includes('Stream-Quelle') ||
    msg.includes('YouTube-Sink') ||
    msg.includes('Playback-Client') ||
    msg.includes('Audio-Stille') ||
    msg.includes('Audio-Signal') ||
    msg.includes('Disconnect Protection') ||
    msg.includes('Pausenscreen') ||
    msg.includes('Startbildschirm') ||
    msg.includes('Delay-Puffer') ||
    msg.includes('Einstellungen gespeichert')
  ) {
    return true;
  }
  if (msg === 'Prozess wird gestartet' && (parsed.process === 'youtube-sink' || String(parsed.process ?? '').startsWith('source-'))) {
    return true;
  }
  return false;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(dirname(opts.out), { recursive: true });
  const logStream = createWriteStream(opts.out, { flags: 'a' });

  const writeRecord = (record) => {
    logStream.write(`${JSON.stringify(record)}\n`);
  };

  console.log(`Monitoring started -> ${opts.out} (interval ${opts.intervalMs} ms)`);
  console.log('Press Ctrl+C to stop.\n');

  let journalProc = null;
  if (opts.journal) {
    journalProc = spawn('journalctl', ['-u', opts.service, '-f', '-n', '0', '-o', 'cat'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let buf = '';
    journalProc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const parsed = JSON.parse(line);
          if (!isRelevantJournalEvent(parsed)) continue;
          const summary = {
            type: 'event',
            ts: parsed.time ?? new Date().toISOString(),
            msg: parsed.msg,
            process: parsed.process ?? null,
            streamer: parsed.streamer ?? null,
            reusedSink: parsed.reusedSink ?? null,
            line: parsed.line ?? null,
            err: parsed.err ?? null,
          };
          if (Array.isArray(parsed.args)) {
            const offIdx = parsed.args.indexOf('-output_ts_offset');
            if (offIdx >= 0) summary.tsOffset = parsed.args[offIdx + 1];
            const bvIdx = parsed.args.indexOf('-b:v');
            if (bvIdx >= 0) summary.bv = parsed.args[bvIdx + 1];
          }
          writeRecord(summary);
          const extra = [
            summary.streamer ? `streamer=${summary.streamer}` : '',
            summary.reusedSink !== null ? `reusedSink=${summary.reusedSink}` : '',
            summary.tsOffset ? `offset=${summary.tsOffset}` : '',
            summary.line ? `line="${summary.line}"` : '',
            summary.err ? `err="${summary.err}"` : '',
          ]
            .filter(Boolean)
            .join(' ');
          console.log(`[${summary.ts}] EVENT: ${summary.msg}${extra ? ` (${extra})` : ''}`);
        } catch {
          // ignore non-JSON lines
        }
      }
    });
  }

  let prevSinkSent = null;
  let prevSinkPid = null;
  let prevRelaySent = null;
  let prevSampleAt = Date.now();
  let zeroSecStreak = 0;

  const sample = async () => {
    const now = Date.now();
    const dtSec = Math.max(0.1, (now - prevSampleAt) / 1000);
    prevSampleAt = now;

    const [{ sink, source }, sockets] = await Promise.all([findFfmpegProcesses(), readSockets()]);

    const rtmpSock = sink
      ? sockets.find(
          (s) =>
            s.pid === sink.pid &&
            !s.peer.startsWith('127.0.0.1:') &&
            (s.peer.endsWith(':1935') || s.peer.endsWith(':443')),
        )
      : null;
    const relaySock = sockets.find((s) => s.local === '127.0.0.1:19351');

    if (!sink || sink.pid !== prevSinkPid) {
      prevSinkSent = null;
      prevSinkPid = sink?.pid ?? null;
    }

    let rtmpMbps = null;
    if (rtmpSock && rtmpSock.bytesSent !== null) {
      if (prevSinkSent !== null && rtmpSock.bytesSent >= prevSinkSent) {
        rtmpMbps = Number((((rtmpSock.bytesSent - prevSinkSent) * 8) / dtSec / 1e6).toFixed(2));
      }
      prevSinkSent = rtmpSock.bytesSent;
    }

    let relayInMbps = null;
    if (relaySock && relaySock.bytesSent !== null) {
      if (prevRelaySent !== null && relaySock.bytesSent >= prevRelaySent) {
        relayInMbps = Number((((relaySock.bytesSent - prevRelaySent) * 8) / dtSec / 1e6).toFixed(2));
      }
      prevRelaySent = relaySock.bytesSent;
    }

    const targetMbps = sink?.targetVideoKbps ? Number((sink.targetVideoKbps / 1000).toFixed(2)) : null;
    const isSpike =
      rtmpMbps !== null && targetMbps !== null && targetMbps > 0 && rtmpMbps > Math.max(targetMbps * 1.35, targetMbps + 2);
    if (rtmpMbps !== null && rtmpMbps < 0.05 && sink) {
      zeroSecStreak += 1;
    } else {
      zeroSecStreak = 0;
    }
    const isFreeze = zeroSecStreak >= 3;

    const ts = new Date(now).toISOString();
    const record = {
      type: 'sample',
      ts,
      sinkPid: sink?.pid ?? null,
      targetMbps,
      rtmpMbps,
      sendQ: rtmpSock?.sendQ ?? null,
      rttMs: rtmpSock?.rttMs ?? null,
      deliveryMbps: rtmpSock?.deliveryMbps !== null && rtmpSock?.deliveryMbps !== undefined ? Number(rtmpSock.deliveryMbps.toFixed(2)) : null,
      relayInMbps,
      sourcePid: source?.pid ?? null,
      sourceOffset: source?.tsOffset ?? null,
      flag: isSpike ? 'SPIKE' : isFreeze ? 'FREEZE' : null,
    };
    writeRecord(record);

    if (sink) {
      const tag = isSpike ? ' [SPIKE!]' : isFreeze ? ' [FREEZE!]' : '';
      console.log(
        `[${ts}] rtmp=${rtmpMbps ?? '-'} Mbit/s (target=${targetMbps ?? '-'}) | relayIn=${relayInMbps ?? '-'} Mbit/s | sendQ=${rtmpSock?.sendQ ?? '-'} | rtt=${rtmpSock?.rttMs ?? '-'}ms | srcOff=${source?.tsOffset ?? '-'}${tag}`,
      );
    } else {
      console.log(`[${ts}] sink=OFFLINE`);
    }
  };

  const timer = setInterval(() => void sample(), opts.intervalMs);
  const shutdown = () => {
    clearInterval(timer);
    journalProc?.kill();
    logStream.end(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
