import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmedIndex} from '../camera-pointer.js';
import {createMouseState, pointerZone, POINTER_ZONES, screenPoint, stepHover, stepMouse} from '../mouse.js';

function hand() {
  let state = createMouseState();
  return (time, gesture, x = 0.5, y = 0.5, ambiguous = false) => {
    const next = stepMouse(state, {gesture, center: gesture ? {x, y} : null, ambiguous}, time);
    state = next.state;
    return next.events;
  };
}

test('a reduced close-up must independently show one unambiguous finger at the same hand', () => {
  const palm = {x:100,y:170,width:120,height:160};
  const finger = {label:'one',score:.89,box:{x:95,y:65,width:125,height:265}};
  const other = {label:'other',score:.7,box:palm};
  assert.deepEqual(confirmedIndex([finger,other],palm,500,375),{...finger,closeUp:true});
  assert.equal(confirmedIndex([other],palm,500,375),null);
  assert.equal(confirmedIndex([{...finger,score:.6}],palm,500,375),null);
  assert.equal(confirmedIndex([finger,{...other,label:'dislike'}],palm,500,375),null);
  assert.equal(confirmedIndex([finger],{...palm,x:350},500,375),null);
  assert.equal(confirmedIndex([finger,{...other,box:{...palm,x:350}}],palm,500,375),null);
  assert.equal(confirmedIndex([{...finger,box:{x:5,y:5,width:20,height:45}}],null,500,375),null);
});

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

test('short travel reaches each exact vertical edge immediately and retains horizontal calibration', () => {
  for (const h of ['center','left','right']) {
    const zone = pointerZone(h, 'short');
    assert.equal(zone.width, POINTER_ZONES[h].width);
    assert.equal(zone.left, POINTER_ZONES[h].left);
    assert.ok(zone.height < pointerZone(h, 'standard').height);
    assert.ok(pointerZone(h, 'wide').height > pointerZone(h, 'standard').height);
    let state = createMouseState();
    for (const [t, y, expected] of [[0,zone.top+zone.height/2,.5], [100,zone.top-.001,0], [200,zone.top+zone.height+.001,1]]) {
      const result = stepMouse(state, {gesture:'one',center:{x:.5,y}}, t, zone);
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
    const r = stepMouse(mouse, {gesture,center:{x:.5,y:.5}}, t, POINTER_ZONES.center);
    mouse = r.state;
    assert.ok(!r.events.some(e => e.type === 'click'));
  }
});
