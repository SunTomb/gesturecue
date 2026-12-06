// All positions are normalized. Positive wheel steps scroll content downward.
const clamp = (v) => Math.max(0, Math.min(1, v));

// Coordinates match the mirrored preview. Side zones keep the hand near one shoulder.
export const POINTER_ZONES = {
  center: {left: 0.18, top: 0.16, width: 0.64, height: 0.68},
  left: {left: 0.16, top: 0.24, width: 0.30, height: 0.56},
  right: {left: 0.54, top: 0.24, width: 0.30, height: 0.56},
};

// Height is independent of the horizontal working area. Keep each zone's midpoint.
export function pointerZone(horizontal = 'center', vertical = 'standard') {
  const zone = POINTER_ZONES[horizontal] ?? POINTER_ZONES.center;
  const height = {wide: 0.90, short: 0.38}[vertical];
  if (!height) return zone;
  return {...zone, top: zone.top + (zone.height - height) / 2, height};
}

// In the browser a logical button can tolerate natural motion anywhere inside it.
// Native windows expose no DOM targets, so use a small normalized pointing area.
export function stepHover(previous, {key, point, native = false, missing = false}, now) {
  const holdMs = 800;
  if (previous && (now < previous.lastFrame || now - previous.lastFrame > 450)) previous = null;
  if (!key || !point) {
    if ((missing || previous?.fired) && previous && now - previous.lastSeen <= 250)
      return {state: {...previous, lastFrame: now, paused: true}, click: false};
    return {state: null, click: false};
  }
  if (previous?.paused && now - previous.lastSeen > 250) previous = null;
  const newTarget = previous && (key !== previous.key || (native && distance(point, previous.origin) > 0.035));
  if (newTarget && previous.fired && now - previous.lastSeen <= 250)
    return {state: {...previous, lastFrame: now, paused: true}, click: false};
  if (!previous || newTarget) {
    return {state: {key, origin: point, elapsed: 0, lastFrame: now, lastSeen: now,
      paused: false, progress: 0, fired: false}, click: false};
  }
  const elapsed = previous.elapsed + (previous.paused ? 0 : now - previous.lastFrame);
  const progress = Math.min(1, elapsed / holdMs);
  const click = !previous.fired && progress === 1;
  return {state: {...previous, elapsed, progress, lastFrame: now, lastSeen: now, paused: false,
    fired: previous.fired || click}, click};
}

export function screenPoint(center, zone = POINTER_ZONES.center) {
  const y = clamp((center.y - zone.top) / zone.height);
  return {x: clamp((center.x - zone.left) / zone.width), y: Math.abs(y - Math.round(y)) < 1e-8 ? Math.round(y) : y};
}

export function createMouseState() {
  return {
    gesture: null, lastFrame: null, pointer: null,
    wheelOrigin: null, nextStepAt: 0, phase: 'idle',
  };
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export function stepMouse(previous, { gesture, center, ambiguous = false }, now,
  zone = POINTER_ZONES.center) {
  const gap = previous.lastFrame === null ? Infinity : now - previous.lastFrame;
  const state = gap > 450 || gap < 0 || ambiguous ? createMouseState() : {...previous};
  state.lastFrame = now;
  const events = [];
  const changed = state.gesture !== gesture;
  state.gesture = gesture;
  if (changed) state.wheelOrigin = null;
  if (!center || ambiguous) {
    state.phase = ambiguous ? 'conflict' : 'idle';
    return { state, events };
  }

  if (gesture === 'one') {
    const target = screenPoint(center, zone);
    const alpha = changed ? 1 : 1 - Math.exp(-Math.max(0, gap) / 85);
    const old = state.pointer || target;
    state.pointer = { x: old.x + alpha * (target.x - old.x), y: old.y + alpha * (target.y - old.y) };
    if (target.y === 0 || target.y === 1) state.pointer.y = target.y;
    state.phase = 'pointer';
    events.push({ type: 'move', ...state.pointer });
  } else if (gesture === 'dislike') {
    if (changed) {
      state.wheelOrigin = center.y;
      state.nextStepAt = now + 350;
    }
    const offset = center.y - state.wheelOrigin;
    state.phase = 'wheel';
    if (Math.abs(offset) >= 0.055 && now >= state.nextStepAt) {
      const steps = Math.sign(offset);
      events.push({ type: 'wheel', steps });
      state.nextStepAt = now + (Math.abs(offset) >= 0.14 ? 160 : 260);
    }
  } else state.phase = 'idle';
  return { state, events };
}
