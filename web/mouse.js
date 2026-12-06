// All positions are normalized. Positive wheel steps scroll content downward.
const clamp = (v) => Math.max(0, Math.min(1, v));

// Coordinates match the mirrored preview. Side zones keep the hand near one shoulder.
export const POINTER_ZONES = {
  center: {left: 0.18, top: 0.16, width: 0.64, height: 0.68},
  left: {left: 0.16, top: 0.24, width: 0.30, height: 0.56},
  right: {left: 0.54, top: 0.24, width: 0.30, height: 0.56},
};

export function screenPoint(center, zone = POINTER_ZONES.center) {
  return { x: clamp((center.x - zone.left) / zone.width), y: clamp((center.y - zone.top) / zone.height) };
}

export function createMouseState() {
  return {
    gesture: null, since: 0, lastFrame: null, lastEvidence: null, pointer: null,
    aimedAt: null, aimCenter: null, clickTarget: null,
    wheelOrigin: null, nextStepAt: 0, phase: 'idle',
  };
}

export function stepMouse(previous, { gesture, center, ambiguous = false }, now, zone = POINTER_ZONES.center) {
  // Do not carry a pending click or wheel motion across a long frame gap.
  const gap = previous.lastFrame === null ? Infinity : now - previous.lastFrame;
  const state = gap > 450 || gap < 0 || ambiguous ? createMouseState() : { ...previous };
  state.lastFrame = now;
  const events = [];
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
    if (now - state.since >= 120) {
      state.aimedAt = now;
      state.aimCenter = center;
    }
    state.phase = 'pointer';
    events.push({ type: 'move', ...state.pointer });
  } else if (gesture === 'like') {
    const nearAim = state.aimCenter &&
      Math.hypot(center.x - state.aimCenter.x, center.y - state.aimCenter.y) <= 0.22;
    if (changed && state.aimedAt !== null && now - state.aimedAt <= 900 && nearAim) {
      // Freeze the last pointed position while the hand changes its shape.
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
