/** Pure control state machine. Timestamps are caller-supplied milliseconds. */
export const COMMANDS = Object.freeze({
  like: 'next',
  dislike: 'previous',
  one: 'pointer',
});

export function createControlState() {
  return {
    phase: 'neutral',
    candidate: null,
    candidateSince: 0,
    lastSeen: 0,
    lockedCommand: null,
    releaseSince: 0,
  };
}

export function stepControl(previous, observation, now, config = {}) {
  const options = {
    stableMs: 400,
    releaseMs: 250,
    missingGraceMs: 180,
    ...config,
  };
  const state = { ...previous };
  const detected =
    Object.hasOwn(COMMANDS, observation?.gesture) && !observation.conflict;
  const gesture = detected ? observation.gesture : null;
  const events = [];
  if (detected) {
    // A suspended tab or stalled camera cannot establish continuous evidence.
    if (now - state.lastSeen > Math.max(500, options.stableMs))
      state.candidate = null;
    state.lastSeen = now;
  }
  const temporarilyMissing =
    !detected && now - state.lastSeen <= options.missingGraceMs;
  if (state.lockedCommand) {
    if (detected || observation?.conflict || temporarilyMissing) {
      state.releaseSince = 0;
      state.phase = observation?.conflict ? 'conflict' : 'locked';
    } else if (!state.releaseSince) {
      state.releaseSince = now;
      state.phase = 'release-pending';
    } else if (now - state.releaseSince >= options.releaseMs) {
      state.lockedCommand = null;
      state.releaseSince = 0;
      state.candidate = null;
      state.phase = 'neutral';
    }
    return { state, events };
  }
  if (!gesture || gesture === 'one') {
    state.candidate = null;
    state.candidateSince = 0;
    state.phase = observation?.conflict
      ? 'conflict'
      : gesture === 'one'
        ? 'pointer'
        : 'neutral';
    return { state, events };
  }
  if (state.candidate !== gesture) {
    state.candidate = gesture;
    state.candidateSince = now;
    state.phase = 'arming';
    return { state, events };
  }
  if (now - state.candidateSince >= options.stableMs) {
    state.lockedCommand = gesture;
    state.phase = 'locked';
    events.push({
      type: 'command',
      command: COMMANDS[gesture],
      gesture,
      at: now,
    });
  } else state.phase = 'arming';
  return { state, events };
}

export function selectTrackedDetection(
  detections,
  trackedBox,
  iou,
  minIou = 0.1
) {
  if (!detections?.length) return null;
  if (!trackedBox)
    return detections.reduce((best, item) =>
      item.score > best.score ? item : best
    );
  const matched = detections
    .map((item) => ({ item, overlap: iou(item.box, trackedBox) }))
    .sort((left, right) => right.overlap - left.overlap)[0];
  return matched.overlap >= minIou ? matched.item : null;
}
