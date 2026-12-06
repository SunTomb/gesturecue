// Controlled diagnostic for the report. Both traces use the deployed state machine.
import { writeFileSync } from 'node:fs';
import { createMouseState, POINTER_ZONES, stepMouse } from '../web/mouse.js';

const screenWidth = 1440;
const timesMs = Array.from({length: 11}, (_, index) => index * 100);
const targetX = .5;

function replay(shifts) {
  let state = createMouseState();
  return timesMs.map((timeMs, index) => {
    const gesture = timeMs < 600 ? 'one' : 'like';
    const cameraX = timeMs < 400 ? targetX : timeMs >= 600 ? .535 : shifts[index - 4];
    const update = stepMouse(state, {gesture, center: {x: cameraX, y: .5}}, timeMs, POINTER_ZONES.center);
    state = update.state;
    return {
      timeMs, gesture, cameraX, pointerX: state.pointer?.x,
      errorPx: (state.pointer.x - targetX) * screenWidth,
      click: update.events.find(event => event.type === 'click') ?? null,
    };
  });
}

const steady = replay([.5, .5]);
const transition = replay([.516, .528]);
if (steady.filter(row => row.click).length !== 1 || transition.filter(row => row.click).length !== 1)
  throw Error('Unexpected number of click events; inspect the current controller before using this figure.');
const report = {
  purpose: 'Illustrative synthetic observations at 10 Hz; no webcam or ONNX inference',
  screenWidth, targetX, zone: POINTER_ZONES.center, steady, transition,
};
const file = new URL('../results/control-ablation/click-transition-diagnostic.json', import.meta.url);
writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
console.log('Terminal click offsets in pixels:', ...[steady, transition].map(rows => rows.find(r => r.click).errorPx));
