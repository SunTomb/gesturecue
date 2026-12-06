import assert from 'node:assert/strict';
import test from 'node:test';
import {createMouseState, pointerZone, POINTER_ZONES, screenPoint, stepHover, stepMouse} from '../mouse.js';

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

function trial() {
  let state = createMouseState();
  return (time, gesture, x = 0.5, ambiguous = false) => {
    const result = stepMouse(state, {gesture, center: gesture ? {x, y: 0.5} : null, ambiguous},
      time, POINTER_ZONES.center, 'steady');
    state = result.state;
    return result;
  };
}

test('short travel reaches each exact vertical edge immediately and retains horizontal calibration', () => {
  for (const h of ['center','left','right']) {
    const zone = pointerZone(h, 'short');
    assert.equal(zone.width, POINTER_ZONES[h].width);
    assert.equal(zone.left, POINTER_ZONES[h].left);
    assert.ok(zone.height < pointerZone(h, 'standard').height);
    assert.ok(pointerZone(h, 'wide').height > pointerZone(h, 'standard').height);
    let state = createMouseState();
    for (const [t, y, expected] of [[0,zone.top+zone.height/2,.5], [100,zone.top-.001,0], [200,zone.top+zone.height+.001,1]]) {
      const result = stepMouse(state, {gesture:'one',center:{x:.5,y}}, t, zone, 'hover');
      state = result.state;
      assert.ok(Math.abs(result.events[0].y - expected) < 1e-12);
    }
  }
});

test('browser hover follows the button despite movement and fires once, never on a quick pass', () => {
  let state = null;
  function visit(t, key, x, missing = false) {
    const next = stepHover(state, {key, point: key ? {x,y:.5} : null, missing}, t);
    state = next.state;
    return next.click;
  }
  for (const [t,key,x] of [[0,'a',.2],[200,'a',.25],[300,'b',.35],[500,'b',.39],[700,'b',.36],[900,'b',.37]])
    assert.equal(visit(t,key,x), false);
  assert.equal(visit(1100,'b',.33), true);
  assert.equal(visit(1200,null,0), false);
  assert.equal(visit(1300,'b',.35), false);
  assert.equal(visit(1500,'b',.37), false);
  visit(1600,'c',.5); visit(1800,'c',.52); visit(2100,'c',.54); visit(2400,'c',.55);
  assert.equal(visit(2600,'c',.56), true);
  visit(2700,null,0,true); visit(3000,null,0,true);
  assert.equal(visit(3100,'c',.5), false);
  assert.equal(state.progress, 0);
});

test('hover pauses across a brief dropout and native movement starts a new dwell, without thumb clicks', () => {
  let state = null;
  for (const [now, x, expected] of [[0,.3,0],[200,.31,.25],[300,null,.25],[400,.3,.25],[500,.5,0],[800,.51,.375],[1100,.49,.75],[1300,.5,1]]) {
    const result = stepHover(state, {key:x === null ? null : 'desktop', point:x === null ? null : {x,y:.5},
      native:true, missing:x === null}, now);
    state = result.state;
    assert.equal(result.click, now === 1300);
    assert.equal(state.progress, expected);
  }
  let mouse = createMouseState();
  for (const [t, gesture] of [[0,'one'],[200,'one'],[300,'like'],[700,'like']]) {
    const r = stepMouse(mouse, {gesture,center:{x:.5,y:.5}}, t, POINTER_ZONES.center, 'hover');
    mouse = r.state;
    assert.ok(!r.events.some(e => e.type === 'click'));
  }
});

test('steady aim takes time and evidence, keeps the rendered and clicked point through curling, and fires once', () => {
  const frame = trial();
  for (const t of [0, 100, 200]) assert.equal(frame(t, 'one').state.phase, 'pointer');
  const lock = frame(300, 'one').state;
  assert.equal(lock.phase, 'anchored');
  for (const [t, x] of [[400, .516], [500, .528]]) {
    assert.deepEqual(frame(t, 'one', x).events, [{type: 'move', ...lock.pointer}]);
  }
  assert.equal(frame(600, 'like', .535).state.phase, 'clickPending');
  assert.deepEqual(frame(900, 'like').events, []);
  assert.deepEqual(frame(1000, 'like').events, [{type: 'click', ...lock.pointer}]);
  assert.deepEqual(frame(1200, 'like').events, []);
  const slow = trial();
  slow(0, 'one');
  assert.equal(slow(300, 'one').state.phase, 'pointer');
  assert.equal(slow(450, 'one').state.phase, 'anchored');
});

test('deliberate large or precise movement releases the target, then a new dwell acquires it', () => {
  for (const [x, delay] of [[.585, 150], [.52, 350]]) {
    const frame = trial();
    for (const t of [0, 100, 200, 300]) frame(t, 'one');
    assert.equal(frame(400, 'one', x).state.phase, 'anchored');
    const moved = frame(400 + delay, 'one', x);
    assert.equal(moved.state.phase, 'pointer');
    assert.ok(moved.events[0].x > .5);
    frame(500 + delay, 'one', x);
    assert.equal(frame(700 + delay, 'one', x).state.phase, 'anchored');
    frame(800 + delay, 'like', x);
    assert.ok(frame(1200 + delay, 'like', x).events[0].x > .5);
  }
});

test('a brief loss at the change of shape can bridge the lock, while loss, conflict, other gestures or an unready aim cancel', () => {
  for (const scenario of ['brief', 'lost', 'conflict', 'wheel', 'unready', 'distant']) {
    const frame = trial();
    frame(0, 'one');
    frame(100, 'one');
    if (scenario !== 'unready') { frame(200, 'one'); frame(300, 'one'); }
    if (['brief', 'lost'].includes(scenario)) frame(400, null);
    if (scenario === 'conflict') frame(400, 'one', .5, true);
    if (scenario === 'wheel') frame(400, 'dislike');
    const at = scenario === 'lost' ? 520 : 450;
    frame(at, 'like', scenario === 'distant' ? .85 : .5);
    assert.equal(frame(at + 400, 'like').events.length, scenario === 'brief' ? 1 : 0, scenario);
  }
});
