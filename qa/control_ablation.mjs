/**
 * Reproducible control-only ablation on a controlled image fixture.
 *
 * This is deliberately NOT a participant/video study.  A small, fixed timeline
 * repeats three HaGRID validation photographs and a blank canvas at 12 Hz.  Each
 * distinct image is evaluated by the deployed browser ONNX Runtime path once;
 * the resulting detections are then replayed identically into every controller.
 * That makes C/D a deterministic regression/ablation of temporal control rather
 * than a claim about real-user performance.
 *
 * Usage (from project root): node qa/control_ablation.mjs
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  createControlState,
  selectTrackedDetection,
  stepControl,
} from '../web/control.js';
import { iou } from '../web/inference.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WEB = path.join(ROOT, 'web');
const OUT = path.join(ROOT, 'results', 'control-ablation');
const FPS = 12;
const STEP_MS = 1000 / FPS;
const CONFIDENCE = 0.55; // Same default passed by app.js to GestureInference.infer.
const SOURCES = Object.freeze({
  blank: null,
  like: 'ba00541c-1f53-4246-aa30-e919aafc4f33.jpg',
  dislike: '18de393a-0c08-4fbc-8969-7d5aa3371da9.jpg',
  one: '43e1be01-b475-4049-98a6-63dcace91a5c.jpg',
});

// `intent` is a fixture annotation, not a classifier label.  The brief_like
// section deliberately contains a real like image while annotated non-intent,
// so shorter stability thresholds have a measurable false-command trade-off.
const SEGMENTS = Object.freeze([
  { source: 'blank', frames: 24, kind: 'neutral', note: 'initial neutral' },
  { source: 'like', frames: 12, kind: 'intent', id: 'next-1', command: 'next' },
  { source: 'blank', frames: 4, kind: 'intent', id: 'next-1', command: 'next', note: 'controlled 333 ms dropout during held like' },
  { source: 'like', frames: 20, kind: 'intent', id: 'next-1', command: 'next' },
  { source: 'blank', frames: 18, kind: 'neutral', note: 'release' },
  { source: 'dislike', frames: 32, kind: 'intent', id: 'previous-1', command: 'previous' },
  { source: 'blank', frames: 18, kind: 'neutral', note: 'release' },
  { source: 'like', frames: 48, kind: 'intent', id: 'next-2-long-hold', command: 'next', note: '4 s hold' },
  { source: 'blank', frames: 18, kind: 'neutral', note: 'release' },
  { source: 'like', frames: 3, kind: 'non_intent', note: 'deliberate 250 ms non-intent exposure' },
  { source: 'blank', frames: 18, kind: 'neutral', note: 'neutral after non-intent exposure' },
  { source: 'like', frames: 9, kind: 'intent', id: 'next-3-short-hold', command: 'next', note: '750 ms intended hold' },
  { source: 'blank', frames: 24, kind: 'neutral', note: 'final release/neutral' },
]);

function mime(file) {
  return file.endsWith('.mjs') || file.endsWith('.js') ? 'text/javascript'
    : file.endsWith('.wasm') ? 'application/wasm'
      : file.endsWith('.onnx') ? 'application/octet-stream'
        : file.endsWith('.html') ? 'text/html; charset=utf-8'
          : file.endsWith('.css') ? 'text/css' : 'application/octet-stream';
}

async function staticServer() {
  const server = http.createServer(async (request, response) => {
    const raw = decodeURIComponent((request.url || '/').split('?')[0]);
    const relative = raw === '/' ? 'index.html' : raw.replace(/^\/+/, '');
    // The app's controlled fixture images are deliberately served read-only from
    // the project data tree; all normal web assets remain rooted at web/.
    const base = relative.startsWith('data/') ? ROOT : WEB;
    const target = path.resolve(base, relative);
    if (!target.startsWith(base + path.sep) && target !== path.join(base, 'index.html')) {
      response.writeHead(403).end(); return;
    }
    try {
      response.writeHead(200, { 'Content-Type': mime(target), 'Cache-Control': 'no-store' });
      response.end(await fs.readFile(target));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function inferSources(url) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return await page.evaluate(async ({ sources, confidence }) => {
      const { GestureInference } = await import('./inference.js');
      const detector = new GestureInference();
      const initializedBackend = await detector.initialize();
      const answers = {};
      for (const [name, file] of Object.entries(sources)) {
        const canvas = document.createElement('canvas');
        canvas.width = 480; canvas.height = 360;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = 'rgb(114,114,114)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (file) {
          const image = new Image(); image.src = `../data/hagrid/images/val/${file}`;
          // The browser app normally obtains frames from a video.  This controlled
          // fixture instead letterboxes the actual validation JPEG into that frame.
          await image.decode();
          const scale = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
          const width = Math.round(image.naturalWidth * scale), height = Math.round(image.naturalHeight * scale);
          ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        }
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const detections = await detector.infer(data.data, canvas.width, canvas.height, confidence);
        answers[name] = detections.map(({ classId, label, score, box }) => ({ classId, label, score, box }));
      }
      const backend = detector.backend;
      await detector.release();
      return { initializedBackend, backend, answers };
    }, { sources: SOURCES, confidence: CONFIDENCE });
  } finally { await browser.close(); }
}

function fixtureTimeline() {
  const frames = [];
  const intents = new Map();
  let index = 0;
  for (const segment of SEGMENTS) {
    for (let within = 0; within < segment.frames; within += 1) {
      const frame = { index, at_ms: Number((index * STEP_MS).toFixed(3)), source: segment.source,
        annotation: segment.kind, intent_id: segment.id || null, expected_command: segment.command || null,
        segment_note: segment.note || null };
      frames.push(frame);
      if (segment.kind === 'intent' && !intents.has(segment.id)) intents.set(segment.id, {
        id: segment.id, expected_command: segment.command, onset_ms: frame.at_ms, end_ms: frame.at_ms,
      });
      if (segment.kind === 'intent') intents.get(segment.id).end_ms = frame.at_ms + STEP_MS;
      index += 1;
    }
  }
  return { frames, intents: [...intents.values()] };
}

function observations(frames, sourceDetections) {
  let trackedBox = null;
  let lastTrackedAt = 0;
  return frames.map((frame) => {
    const detections = sourceDetections[frame.source];
    const commands = detections.filter((item) => item.label !== 'other');
    const conflict = commands.some((item) => item.label === 'like') && commands.some((item) => item.label === 'dislike');
    let selected = conflict ? null : selectTrackedDetection(commands, trackedBox, iou);
    // This exactly mirrors app.js present-mode selection/release bookkeeping.
    if (selected) { trackedBox = selected.box; lastTrackedAt = frame.at_ms; }
    else if (frame.at_ms - lastTrackedAt > 180) trackedBox = null;
    return { ...frame, detections, selected: selected ? { label: selected.label, score: selected.score, box: selected.box } : null,
      observation: { gesture: selected?.label, conflict } };
  });
}

function eachFrame(observations) {
  return observations.flatMap((frame) => {
    const command = frame.observation.gesture === 'like' ? 'next'
      : frame.observation.gesture === 'dislike' ? 'previous' : null;
    return command ? [{ at: frame.at_ms, command, gesture: frame.observation.gesture }] : [];
  });
}

function stableInterval(observations, { stableMs = 400, intervalMs = 400 } = {}) {
  let candidate = null, candidateSince = 0, nextAt = Infinity;
  const events = [];
  for (const frame of observations) {
    const gesture = frame.observation.conflict ? null : frame.observation.gesture;
    if (!gesture || gesture === 'one') { candidate = null; nextAt = Infinity; continue; }
    if (candidate !== gesture) { candidate = gesture; candidateSince = frame.at_ms; nextAt = Infinity; continue; }
    if (frame.at_ms - candidateSince < stableMs) continue;
    if (nextAt === Infinity || frame.at_ms >= nextAt) {
      events.push({ at: frame.at_ms, command: gesture === 'like' ? 'next' : 'previous', gesture });
      nextAt = frame.at_ms + intervalMs;
    }
  }
  return events;
}

function deployedReleaseLatch(observations, config) {
  let state = createControlState();
  const events = [];
  for (const frame of observations) {
    const result = stepControl(state, frame.observation, frame.at_ms, config);
    state = result.state;
    events.push(...result.events.map(({ at, command, gesture }) => ({ at, command, gesture })));
  }
  return events;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
}

function score(events, frames, intents) {
  const windows = intents.map((intent) => ({ ...intent, close_ms: intent.end_ms + 300 }));
  const perIntent = windows.map((intent) => {
    const local = events.filter((event) => event.at >= intent.onset_ms && event.at <= intent.close_ms);
    const correct = local.filter((event) => event.command === intent.expected_command);
    const wrong = local.filter((event) => event.command !== intent.expected_command);
    return { ...intent, events: local, first_correct_at_ms: correct[0]?.at ?? null,
      successful: correct.length === 1 && wrong.length === 0,
      repeat_count: Math.max(0, correct.length - 1), wrong_count: wrong.length,
      latency_ms: correct[0] ? Number((correct[0].at - intent.onset_ms).toFixed(3)) : null };
  });
  const inside = (event) => windows.some((window) => event.at >= window.onset_ms && event.at <= window.close_ms);
  const falseEvents = events.filter((event) => !inside(event));
  const neutralMs = frames.filter((frame) => frame.annotation !== 'intent').length * STEP_MS;
  const latencies = perIntent.map((item) => item.latency_ms).filter((item) => item !== null);
  const metric = {
    intents: perIntent.length,
    exact_once_successes: perIntent.filter((item) => item.successful).length,
    exact_once_rate: Number((perIntent.filter((item) => item.successful).length / perIntent.length).toFixed(4)),
    repeats: perIntent.reduce((total, item) => total + item.repeat_count, 0),
    wrong_direction: perIntent.reduce((total, item) => total + item.wrong_count, 0),
    missed: perIntent.filter((item) => item.first_correct_at_ms === null).length,
    false_events: falseEvents.length,
    non_intent_minutes: Number((neutralMs / 60000).toFixed(6)),
    false_per_minute: Number((falseEvents.length / (neutralMs / 60000)).toFixed(3)),
    latency_ms_p50: percentile(latencies, 0.5), latency_ms_p95: percentile(latencies, 0.95), latency_n: latencies.length,
  };
  return { metric, per_intent: perIntent, false_events: falseEvents };
}

function compactRow(name, result, config = {}) {
  return { name, config, ...result.metric };
}

function mdTable(rows) {
  const columns = ['name', 'exact_once_successes', 'intents', 'exact_once_rate', 'repeats', 'wrong_direction', 'missed', 'false_events', 'false_per_minute', 'latency_ms_p50', 'latency_ms_p95'];
  return [`| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${columns.map((column) => row[column] ?? '—').join(' | ')} |`)].join('\n');
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const { server, url } = await staticServer();
  let inference;
  try { inference = await inferSources(url); } finally { await new Promise((resolve) => server.close(resolve)); }
  const { frames, intents } = fixtureTimeline();
  const trace = observations(frames, inference.answers);
  const sourceHash = createHash('sha256').update(await fs.readFile(path.join(WEB, 'control.js'))).digest('hex');

  const c = [
    ['C1_each_frame', eachFrame(trace), { controller: 'fixture comparator: emits every command-labelled frame' }],
    ['C2_stable_400_interval_400', stableInterval(trace), { controller: 'fixture comparator: 400 ms stable then 400 ms repeat interval', stableMs: 400, intervalMs: 400 }],
    ['C3_release_latch_no_grace', deployedReleaseLatch(trace, { stableMs: 400, releaseMs: 250, missingGraceMs: 0 }), { controller: 'web/control.js stepControl', stableMs: 400, releaseMs: 250, missingGraceMs: 0 }],
    ['C4_release_latch_deployed', deployedReleaseLatch(trace, { stableMs: 400, releaseMs: 250, missingGraceMs: 180 }), { controller: 'web/control.js stepControl; deployed defaults', stableMs: 400, releaseMs: 250, missingGraceMs: 180 }],
  ].map(([name, events, config]) => ({ name, config, events, ...score(events, trace, intents) }));

  const d = [];
  for (const stableMs of [100, 200, 300, 400]) for (const releaseMs of [200, 250, 300]) {
    const config = { stableMs, releaseMs, missingGraceMs: 180, controller: 'web/control.js stepControl' };
    const events = deployedReleaseLatch(trace, config);
    d.push({ name: `D_stable_${stableMs}_release_${releaseMs}`, config, events, ...score(events, trace, intents) });
  }
  const cRows = c.map((item) => compactRow(item.name, item, item.config));
  const dRows = d.map((item) => compactRow(item.name, item, item.config));
  const deployed = c.find((item) => item.name === 'C4_release_latch_deployed');
  const result = {
    purpose: 'Controlled fixed-image replay; not a participant, webcam, or sealed-test result.',
    reproducibility: { fps: FPS, step_ms: STEP_MS, confidence: CONFIDENCE, model: 'web/model/gesture.onnx', control_js_sha256: sourceHash,
      browser_backend: inference.backend, initialized_backend: inference.initializedBackend, sources: SOURCES,
      source_note: 'Each distinct source was inferred by deployed browser ONNX Runtime, then its detections were replayed at each fixture timestamp.' },
    metric_definitions: {
      exact_once_success: 'An annotated intent window has exactly one matching command and no opposite command.',
      repeat: 'Additional matching command in that intent window after the first.',
      wrong_direction: 'Opposite command in an intent window.', missed: 'No matching command in an intent window.',
      false_event: 'Command outside all intent windows; false/minute divides by all non-intent fixture time.',
      latency: 'First matching command timestamp minus annotated intent onset; P50/P95 are over non-missed intents.',
    },
    annotation_note: 'The 333 ms blank gap and 250 ms non-intent like exposure are deliberately controlled fixture perturbations. They are not human motion, genuine camera dropout, nor a claim of participant false-trigger rate.',
    intents, source_detections: inference.answers, c_ablation: c, d_latency_tradeoff: d,
    deployed_selection: { name: deployed.name, config: deployed.config, metrics: deployed.metric },
  };
  await fs.writeFile(path.join(OUT, 'detection_timeline.json'), JSON.stringify({ purpose: result.purpose, sources: SOURCES, frames: trace }, null, 2));
  await fs.writeFile(path.join(OUT, 'control_ablation.json'), JSON.stringify(result, null, 2));
  const report = `# Control ablation C/D — controlled fixture replay\n\n` +
    `This is a deterministic **fixture/replay**, not a real participant or webcam result. ` +
    `Three fixed HaGRID validation JPEGs plus a blank 480×360 canvas were inferred through the deployed browser ONNX path (${inference.backend}), then the same timestamped detections were replayed through each controller.\n\n` +
    `- Trace: 12 FPS, ${trace.length} frames (${(trace.length / FPS).toFixed(2)} s); ${intents.length} annotated intended commands; threshold ${CONFIDENCE}.\n` +
    `- Deployed controller source: \`web/control.js\` SHA-256 \`${sourceHash}\`; deployment config: stable 400 ms, release 250 ms, missing grace 180 ms.\n` +
    `- The fixture explicitly includes neutral/release segments, a 4 s long hold, a 333 ms controlled blank gap while locked, and a 250 ms deliberate non-intent like exposure. These perturbations are annotations, not participant behavior.\n\n` +
    `## C. Control-policy ablation\n\n${mdTable(cRows)}\n\n` +
    `## D. Stability/release scan (actual deployed state machine with only config varied)\n\n${mdTable(dRows)}\n\n` +
    `Metric definitions: exact-once success requires exactly one correct and zero opposite events in an annotated intent window; repeats are additional correct events; wrong direction is an opposite event; missed is no matching event. False events are all events outside intent windows, normalized by all non-intent fixture time. Latency is from annotated intent onset to first matching command, reported on non-missed intents.\n\n` +
    `Raw per-frame deployed ONNX detections and annotations: [detection_timeline.json](detection_timeline.json). Full per-policy event accounting: [control_ablation.json](control_ablation.json).\n`;
  await fs.writeFile(path.join(OUT, 'REPORT.md'), report);
  console.log(JSON.stringify({ output: OUT, backend: inference.backend, c: cRows, d: dRows }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
