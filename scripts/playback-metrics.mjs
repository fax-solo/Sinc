#!/usr/bin/env node
/**
 * Summarises Sinc playback metrics from adb logcat output.
 *
 * Usage:
 *   adb logcat -v brief -s SincPlayer:I SincPreload:I > session.log
 *   node scripts/playback-metrics.mjs session.log
 *   adb logcat -d -s SincPlayer:I | node scripts/playback-metrics.mjs
 *   node scripts/playback-metrics.mjs --self-test
 *
 * Every field comes from monotonic timestamps (SystemClock.elapsedRealtime)
 * recorded on-device; this script only aggregates them. One log per scenario
 * keeps the groups meaningful (see docs/PLAYBACK_LATENCY_QA.md).
 */
import { readFileSync } from 'node:fs';

const METRIC_FIELDS = [
  'prepareMs',
  'playMs',
  'audibleMs',
  'preloadLeadMs',
  'rebufferCount',
  'rebufferMs',
];

/** Last event per track id, in first-seen order (later events carry final values). */
export function parseMetrics(text) {
  const byId = new Map();
  const tracks = [];
  for (const line of text.split(/\r?\n/)) {
    const marker = line.indexOf('metrics ');
    if (marker < 0) continue;
    const fields = {};
    for (const part of line
      .slice(marker + 'metrics '.length)
      .trim()
      .split(/\s+/)) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const key = part.slice(0, eq);
      const raw = part.slice(eq + 1);
      fields[key] =
        raw === 'true' ? true : raw === 'false' ? false : /^-?\d+$/.test(raw) ? Number(raw) : raw;
    }
    if (!fields.trackId) continue;
    const id = String(fields.trackId);
    const existing = byId.get(id);
    if (existing) {
      Object.assign(existing, fields);
    } else {
      const entry = { ...fields };
      byId.set(id, entry);
      tracks.push(entry);
    }
  }
  return tracks;
}

/** Byte-warm throughput lines: "warmed <bytes> bytes in <ms>ms". */
export function parseWarms(text) {
  const warms = [];
  const re = /warmed (\d+) bytes in (\d+)ms/g;
  for (const line of text.split(/\r?\n/)) {
    let match;
    while ((match = re.exec(line)) !== null) {
      warms.push({ bytes: Number(match[1]), ms: Number(match[2]) });
    }
  }
  return warms;
}

/** Nearest-rank p95, median averaged for even counts. Null when no samples. */
export function stats(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const rank = Math.max(1, Math.ceil(0.95 * sorted.length));
  return {
    count: sorted.length,
    min: sorted[0],
    median,
    p95: sorted[rank - 1],
    max: sorted[sorted.length - 1],
  };
}

function formatStats(name, values) {
  const s = stats(values);
  if (!s) return `${name.padEnd(13)} no samples`;
  const round = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  return (
    `${name.padEnd(13)} n=${String(s.count).padEnd(3)} ` +
    `min=${round(s.min).padEnd(6)} median=${round(s.median).padEnd(6)} ` +
    `p95=${round(s.p95).padEnd(6)} max=${round(s.max)}`
  );
}

export function report(text) {
  const tracks = parseMetrics(text);
  const lines = [`tracks: ${tracks.length}`];
  for (const field of METRIC_FIELDS) {
    lines.push(
      formatStats(
        field,
        tracks.map((t) => t[field]).filter((v) => typeof v === 'number')
      )
    );
  }
  const warmMs = parseWarms(text)
    .filter((w) => w.ms > 0)
    .map((w) => w.bytes / 1024 / (w.ms / 1000));
  if (warmMs.length > 0) lines.push(formatStats('warmKiB/s', warmMs));
  return lines.join('\n');
}

function selfTest() {
  const sample = [
    'I/SincPlayer: metrics trackId=a preloaded=false prepareMs=100 playMs=150 audibleMs=200 rebufferCount=0 rebufferMs=0',
    'I/SincPlayer: metrics trackId=b preloaded=true prepareMs=50 playMs=60 audibleMs=80 preloadLeadMs=4000 rebufferCount=1 rebufferMs=500',
    'I/SincPlayer: metrics trackId=a preloaded=false prepareMs=100 playMs=150 audibleMs=220 rebufferCount=1 rebufferMs=700',
    'I/SincPreload: warmed 2048 bytes in 4ms for https://x',
  ].join('\n');
  const tracks = parseMetrics(sample);
  if (tracks.length !== 2) throw new Error(`expected 2 tracks, got ${tracks.length}`);
  if (tracks[0].audibleMs !== 220) throw new Error('last event per track must win');
  if (tracks[0].rebufferMs !== 700) throw new Error('final rebuffer duration must win');
  if (tracks[1].preloadLeadMs !== 4000) throw new Error('preload lead lost');
  const s = stats([10, 20, 30, 40]);
  if (s.median !== 25 || s.p95 !== 40 || s.count !== 4)
    throw new Error(`bad stats ${JSON.stringify(s)}`);
  if (stats([]) !== null) throw new Error('empty stats must be null');
  console.log('self-test ok');
}

if (process.argv[1] && process.argv[1].endsWith('playback-metrics.mjs')) {
  const arg = process.argv[2];
  if (arg === '--self-test') {
    selfTest();
  } else {
    const text = arg ? readFileSync(arg, 'utf8') : readFileSync(0, 'utf8');
    console.log(report(text));
  }
}
