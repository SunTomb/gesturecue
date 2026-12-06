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
    gesture: null, since: 0, lastFrame: null, lastEvidence: null, pointer: null,
    aimedAt: null, aimCenter: null, clickTarget: null,
    dwell: null, anchor: null, driftSince: null, missing: false,
    wheelOrigin: null, nextStepAt: 0, phase: 'idle',
  };
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
};

function updateAnchor(state, center, now, zone) {
  if (state.anchor) {
    const offset = distance(center, state.anchor.center);
    // Small adjustments must persist longer than an ordinary shape transition.
    if (offset <= 0.012) state.driftSince = null;
    else state.driftSince ??= now;
    const releaseMs = offset >= 0.035 ? 120 : 330;
    if (state.driftSince === null || now - state.driftSince < releaseMs) return;
    state.anchor = null;
    state.driftSince = null;
  }
  if (!state.dwell || distance(center, state.dwell.origin) > 0.012) {
    state.dwell = {origin: center, since: now, samples: [center]};
    return;
  }
  const samples = [...state.dwell.samples, center];
  state.dwell = {...state.dwell, samples};
  if (now - state.dwell.since < 250 || samples.length < 3) return;
  const stable = {x: median(samples.map(p => p.x)), y: median(samples.map(p => p.y))};
  state.anchor = {center: stable, point: screenPoint(stable, zone)};
  state.dwell = null;
}

export function stepMouse(previous, { gesture, center, ambiguous = false }, now,
  zone = POINTER_ZONES.center, clickMode = 'classic') {
  // Do not carry a pending click or wheel motion across a long frame gap.
  const gap = previous.lastFrame === null ? Infinity : now - previous.lastFrame;
  const stableAim = clickMode === 'steady';
  const lostAim = stableAim && previous.missing && now - previous.lastEvidence > 180;
  const state = gap > 450 || gap < 0 || ambiguous || lostAim ? createMouseState() : { ...previous };
  state.lastFrame = now;
  const events = [];
  if (stableAim && !center && !ambiguous) {
    state.dwell = null;
    state.driftSince = null;
    state.missing = true;
    if ((state.anchor || state.clickTarget) && now - state.lastEvidence <= 180) {
      state.phase = state.clickTarget ? 'clickPending' : 'anchored';
      return {state, events};
    }
    state.anchor = null;
    state.clickTarget = null;
  } else state.missing = false;
  if (!center && !ambiguous && state.clickTarget && now - state.lastEvidence <= 180) {
    // A brief missed detection neither clicks nor discards a thumb being confirmed.
    state.phase = 'clickPending';
    return { state, events };
  }
  const changed = state.gesture !== gesture;
  if (changed) {
    state.gesture = gesture;
    state.since = now;
    state.clickTarget = null;
    state.wheelOrigin = null;
    state.dwell = null;
    state.driftSince = null;
    if (gesture !== 'like') state.anchor = null;
  }
  if (!center || ambiguous) {
    state.phase = ambiguous ? 'conflict' : 'idle';
    return { state, events };
  }
  state.lastEvidence = now;

  if (gesture === 'one') {
    const target = screenPoint(center, zone);
    const alpha = changed ? 1 : 1 - Math.exp(-Math.max(0, gap) / 85);
    const old = state.pointer || target;
    state.pointer = { x: old.x + alpha * (target.x - old.x), y: old.y + alpha * (target.y - old.y) };
    if (clickMode === 'hover' && (target.y === 0 || target.y === 1)) state.pointer.y = target.y;
    if (stableAim) {
      updateAnchor(state, center, now, zone);
      if (state.anchor) state.pointer = state.anchor.point;
    } else if (clickMode === 'classic' && now - state.since >= 120) {
      state.aimedAt = now;
      state.aimCenter = center;
    }
    state.phase = state.anchor ? 'anchored' : 'pointer';
    events.push({ type: 'move', ...state.pointer });
  } else if (gesture === 'like' && clickMode === 'hover') {
    state.phase = 'idle';
  } else if (gesture === 'like') {
    if (stableAim && changed) {
      state.aimCenter = state.anchor?.center ?? null;
      state.aimedAt = state.anchor ? now : null;
      state.anchor = null;
    }
    const nearAim = state.aimCenter &&
      Math.hypot(center.x - state.aimCenter.x, center.y - state.aimCenter.y) <= 0.22;
    if (changed && state.aimedAt !== null && now - state.aimedAt <= 900 && nearAim) {
      // In steady mode the displayed pointer already corresponds to the anchor.
      state.clickTarget = state.pointer;
      state.aimedAt = null;
    }
    if (!nearAim) state.clickTarget = null;
    if (state.clickTarget && now - state.since >= 400) {
      events.push({ type: 'click', ...state.clickTarget });
      state.clickTarget = null;
      state.phase = 'clicked';
    } else if (state.clickTarget) state.phase = 'clickPending';
    else if (changed || state.phase !== 'clicked') state.phase = 'needAim';
  } else if (gesture === 'dislike') {
    state.aimedAt = null;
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
  }
  return { state, events };
}
