import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createControlState,
  selectTrackedDetection,
  stepControl,
} from '../control.js';
import {
  decodeYoloOutput,
  letterboxDimensions,
  letterboxRgba,
  nms,
} from '../inference.js';

test('letterbox uses integer padding and preserves the fill border', () => {
  const transform = letterboxDimensions(640, 480);
  assert.equal(transform.padX, 0);
  assert.equal(transform.padY, 52);
  const source = new Uint8ClampedArray(640 * 480 * 4).fill(255);
  const prepared = letterboxRgba(source, 640, 480);
  assert.equal(prepared[0], 114);
  assert.equal(prepared[52 * 416 * 4], 255);
});

test('decoder reads four class rows without an objectness score', () => {
  const anchors = 2;
  const data = new Float32Array(8 * anchors);
  data.set([208, 208, 208, 208, 100, 100, 100, 100]);
  data[4 * anchors] = 0.9;
  data[5 * anchors + 1] = 0.8;
  const result = decodeYoloOutput(
    data,
    [1, 8, anchors],
    letterboxDimensions(416, 416),
    416,
    416,
    0.5
  );
  assert.equal(result.length, 2);
  assert.equal(result[0].label, 'like');
  assert.equal(result[1].label, 'dislike');
  assert.equal(nms(result).length, 2);
});

test('a held page gesture fires once and requires release', () => {
  let state = createControlState();
  let result = stepControl(state, { gesture: 'like' }, 0);
  state = result.state;
  result = stepControl(state, { gesture: 'like' }, 400);
  state = result.state;
  assert.deepEqual(
    result.events.map((event) => event.command),
    ['next']
  );
  result = stepControl(state, { gesture: 'like' }, 800);
  state = result.state;
  assert.equal(result.events.length, 0);
  state = stepControl(state, {}, 1100).state;
  state = stepControl(state, {}, 1400).state;
  assert.equal(state.phase, 'neutral');
});

test('tracker rejects a different hand until the old track is released', () => {
  const tracked = { x: 10, y: 10, width: 30, height: 30 };
  const anotherHand = {
    label: 'like',
    score: 0.99,
    box: { x: 200, y: 200, width: 30, height: 30 },
  };
  assert.equal(
    selectTrackedDetection([anotherHand], tracked, () => 0),
    null
  );
});

test('an opposite command or two conflicting hands cannot release a held gesture', () => {
  let state = stepControl(createControlState(), { gesture: 'like' }, 0).state;
  state = stepControl(state, { gesture: 'like' }, 400).state;
  for (const [observation, time] of [
    [{ conflict: true }, 800],
    [{ conflict: true }, 1600],
    [{ gesture: 'dislike' }, 2000],
    [{ gesture: 'dislike' }, 2400],
  ]) {
    const next = stepControl(state, observation, time);
    assert.equal(next.state.lockedCommand, 'like');
    assert.deepEqual(next.events, []);
    state = next.state;
  }
});
