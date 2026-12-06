import assert from 'node:assert/strict';
import test from 'node:test';
import {createMouseState, POINTER_ZONES, screenPoint, stepMouse} from '../mouse.js';

function hand() {
  let state = createMouseState();
  return (time, gesture, x = 0.5, y = 0.5, ambiguous = false) => {
    const next = stepMouse(state, {gesture, center: gesture ? {x, y} : null, ambiguous}, time);
    state = next.state;
    return next.events;
  };
}

test('camera working area reaches all viewport edges before the hand leaves the frame', () => {
  assert.deepEqual(screenPoint({x: 0.15, y: 0.13}), {x: 0, y: 0});
  assert.deepEqual(screenPoint({x: 0.85, y: 0.87}), {x: 1, y: 1});
  for (const zone of [POINTER_ZONES.left, POINTER_ZONES.right]) {
    const {events: [move]} = stepMouse(createMouseState(), {
      gesture: 'one', center: {x: zone.left + zone.width / 2, y: zone.top + zone.height / 2},
    }, 100, zone);
    assert.ok(Math.abs(move.x - 0.5) < 1e-8 && Math.abs(move.y - 0.5) < 1e-8);
    assert.deepEqual(screenPoint({x: zone.left, y: zone.top}, zone), {x: 0, y: 0});
    assert.deepEqual(screenPoint({x: zone.left + zone.width + 0.01, y: 0.81}, zone), {x: 1, y: 1});
  }
});

test('changing shape clicks the last aim once; a new aim rearms the click', () => {
  const observe = hand();
  observe(0, 'one');
  const [aim] = observe(150, 'one');
  assert.deepEqual(observe(250, 'like', 0.57), []);
  const [click] = observe(650, 'like', 0.58);
  assert.deepEqual(click, {...aim, type: 'click'});
  assert.deepEqual(observe(900, 'like'), []);
  observe(1000, null);
  observe(1100, 'like');
  assert.deepEqual(observe(1500, 'like'), []);
  observe(1600, 'one');
  observe(1800, 'one');
  observe(1950, 'like');
  assert.equal(observe(2350, 'like')[0].type, 'click');
});

test('no click from a thumb alone, a conflicting second hand, a stale aim or a distant hand', () => {
  for (const condition of ['thumbOnly', 'conflict', 'stale', 'far']) {
    const observe = hand();
    if (condition !== 'thumbOnly') { observe(0, 'one'); observe(150, 'one'); }
    if (condition === 'conflict') observe(200, 'one', 0.5, 0.5, true);
    const at = condition === 'stale' ? 1250 : 250;
    const x = condition === 'far' ? 0.91 : 0.5;
    observe(at, 'like', x);
    assert.deepEqual(observe(at + 400, 'like', x), [], condition);
  }
});

test('wheel starts after dwell, goes both ways, stops at anchor or on loss, and limits repeats', () => {
  const observe = hand();
  observe(0, 'dislike');
  assert.deepEqual(observe(200, 'dislike', 0.5, 0.7), []);
  assert.deepEqual(observe(400, 'dislike', 0.5, 0.7), [{type: 'wheel', steps: 1}]);
  assert.deepEqual(observe(450, 'dislike', 0.5, 0.7), []);
  assert.deepEqual(observe(650, 'dislike', 0.5, 0.51), []);
  assert.deepEqual(observe(800, 'dislike', 0.5, 0.36), [{type: 'wheel', steps: -1}]);
  assert.deepEqual(observe(900, null), []);
  assert.deepEqual(observe(1000, 'dislike', 0.5, 0.36), []);
  assert.deepEqual(observe(1400, 'dislike', 0.5, 0.36), []);
});

test('one missed frame does not click, but a returning thumb at the aimed position confirms once', () => {
  const observe = hand();
  observe(0, 'one');
  observe(150, 'one');
  observe(250, 'like');
  observe(450, 'like');
  assert.deepEqual(observe(550, null), []);
  assert.equal(observe(650, 'like')[0].type, 'click');
  assert.deepEqual(observe(800, 'like'), []);
});

test('moving the thumb away during confirmation cancels the pending click', () => {
  const observe = hand();
  observe(0, 'one');
  observe(150, 'one');
  observe(250, 'like');
  assert.deepEqual(observe(650, 'like', 0.86), []);
  assert.deepEqual(observe(850, 'like'), []);
});
