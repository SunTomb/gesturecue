import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_RECORDING_SECONDS,
  MIN_RECORDING_SECONDS,
  ScreenDemoRecorder,
  recordingFileName,
  supportedMimeType,
} from '../recording.js';

class FakeTrack extends EventTarget {
  constructor() { super(); this.stopped = false; }
  stop() { if (!this.stopped) { this.stopped = true; this.dispatchEvent(new Event('ended')); } }
}
class FakeRecorder {
  static isTypeSupported(value) { return value.startsWith('video/webm'); }
  constructor(stream, options = {}) { this.stream = stream; this.mimeType = options.mimeType || 'video/webm'; this.state = 'inactive'; }
  start() { this.state = 'recording'; }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['fixture']) });
    this.onstop?.();
  }
}

test('recording helpers choose a WebM type and deterministic filename shape', () => {
  assert.equal(supportedMimeType(FakeRecorder), 'video/webm;codecs=vp9,opus');
  assert.match(recordingFileName(new Date(2026, 11, 7, 8, 9, 10)), /^gesture-demo-20261207-080910\.webm$/);
  assert.equal(MIN_RECORDING_SECONDS, 10);
  assert.equal(MAX_RECORDING_SECONDS, 120);
});

test('synthetic fixture refuses early stop and downloads after an eligible stop', async () => {
  let now = 0;
  const track = new FakeTrack();
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const states = [], downloads = [];
  const recorder = new ScreenDemoRecorder({
    mediaDevices: { getDisplayMedia: async () => stream },
    MediaRecorderCtor: FakeRecorder,
    now: () => now,
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => {},
    onState: (state) => states.push(state),
    download: (blob, name) => downloads.push({ blob, name }),
  });
  assert.equal(await recorder.start(), true);
  now = 9_999;
  assert.equal(recorder.stop(), false);
  now = 10_100;
  assert.equal(recorder.stop(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name.endsWith('.webm'), true);
  assert.equal(states.at(-1).result.validDuration, true);
});

test('synthetic directory fixture writes the WebM chunk without a browser download', async () => {
  let now = 0;
  const track = new FakeTrack();
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const writes = [];
  let closed = false;
  const recorder = new ScreenDemoRecorder({
    mediaDevices: { getDisplayMedia: async () => stream },
    MediaRecorderCtor: FakeRecorder,
    now: () => now,
    setIntervalFn: () => 1,
    clearIntervalFn: () => {},
    setTimeoutFn: () => 2,
    clearTimeoutFn: () => {},
    download: () => assert.fail('directory recording must not fall back to download'),
  });
  recorder.directory = {
    name: 'demo-recordings',
    getFileHandle: async (name) => ({
      createWritable: async () => ({
        write: async (chunk) => writes.push({ name, chunk }),
        close: async () => { closed = true; },
      }),
    }),
  };
  await recorder.start();
  now = 12_000;
  recorder.stop();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name.endsWith('.webm'), true);
  assert.equal(writes[0].chunk.size > 0, true);
  assert.equal(closed, true);
  assert.equal(recorder.phase, 'complete');
});

test('canceling Chrome sharing leaves the target folder untouched and allows retry', async () => {
  let handles = 0;
  let lastState;
  const recorder = new ScreenDemoRecorder({
    mediaDevices: { getDisplayMedia: async (options) => {
      assert.equal(options.selfBrowserSurface, 'include');
      throw new DOMException('canceled', 'NotAllowedError');
    } },
    MediaRecorderCtor: FakeRecorder,
    now: () => 0, setIntervalFn: () => 1, clearIntervalFn: () => {},
    setTimeoutFn: () => 2, clearTimeoutFn: () => {}, onState: (state) => { lastState = state; },
  });
  recorder.directory = { getFileHandle: async () => { handles += 1; } };
  assert.equal(await recorder.start(), false);
  assert.equal(handles, 0);
  assert.equal(lastState.phase, 'error');
  assert.equal(recorder.isRecording, false);
});
