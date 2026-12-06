// The report compares two retired controllers. Read the measured revision from Git.
import { existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const repo = existsSync(new URL('.git', root)) ? root : new URL('output/gesturecue-source/', root);
const historical = execFileSync('git', ['show','46b122f:web/mouse.js'], {cwd:fileURLToPath(repo)});
const {createMouseState, POINTER_ZONES, stepMouse} = await import('data:text/javascript;base64,' + historical.toString('base64'));

const screenWidth = 1440;
const timesMs = Array.from({length: 11}, (_, index) => index * 100);
const targetX = .5;

function replay(shifts, mode) {
  let state = createMouseState();
  return timesMs.map((timeMs, index) => {
    const gesture = timeMs < 600 ? 'one' : 'like';
    const cameraX = timeMs < 400 ? targetX : timeMs >= 600 ? .535 : shifts[index - 4];
    const update = stepMouse(state, {gesture, center: {x: cameraX, y: .5}}, timeMs, POINTER_ZONES.center, mode);
    state = update.state;
    return {
      timeMs, gesture, cameraX, phase: state.phase, pointerX: state.pointer?.x,
      errorPx: (state.pointer.x - targetX) * screenWidth,
      click: update.events.find(event => event.type === 'click') ?? null,
    };
  });
}

const steady = replay([.5, .5], 'classic');
const transition = replay([.516, .528], 'classic');
const trialTransition = replay([.516, .528], 'steady');
const traces = [steady, transition, trialTransition];
if (traces.some(rows => rows.filter(row => row.click).length !== 1))
  throw Error('Unexpected number of click events; inspect the current controller before using this figure.');
const report = {
  purpose: 'Illustrative synthetic observations at 10 Hz; no webcam or ONNX inference',
  screenWidth, targetX, zone: POINTER_ZONES.center, steady, transition, trialTransition,
};
const file = new URL('../results/control-ablation/click-transition-diagnostic.json', import.meta.url);
writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
console.log('Terminal click offsets in pixels (classic stable, classic drifting, steady drifting):',
  ...traces.map(rows => (rows.find(r => r.click).click.x - targetX) * screenWidth));
