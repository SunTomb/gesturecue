#!/usr/bin/env node
// Safe: always launches Python in diagnostic mode, so SendInput is never called.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { launch, validCommand } = require('./desktop_launcher.cjs');

async function replayDesktop(page, clickMode) {
  await page.selectOption('#click-mode', clickMode);
  // Observe acknowledgements of the real binding. The Python adapter is in diagnostic mode.
  await page.evaluate(() => {
    const send = window.gestureDesktopInput;
    window.accepted = [];
    window.gestureDesktopInput = async (command) => {
      const reply = await send(command);
      if (reply.armed && reply.diagnostic) window.accepted.push(command);
      return reply;
    };
  });
  await page.locator('#start-camera').click();
  await page.locator('#desktop-toggle').click({timeout: 40000});
  await page.waitForFunction(() => window.accepted.some(event => event.type === 'wheel' && event.steps < 0),
    null, {timeout: 45000});
  const report = await page.evaluate(() => ({
    backend: document.querySelector('#backend-status').textContent,
    moves: window.accepted.filter(e => e.type === 'move').length,
    clicks: window.accepted.filter(e => e.type === 'click').length,
    clickMatchesLastMove: window.accepted.every((event, i, events) => {
      if (event.type !== 'click') return true;
      const move = events.slice(0, i).findLast(item => item.type === 'move');
      return move && event.x === move.x && event.y === move.y;
    }),
    wheelSteps: window.accepted.filter(e => e.type === 'wheel').map(e => e.steps),
    webpageTopic: document.querySelector('[data-mouse-topic][aria-pressed="true"]').dataset.mouseTopic,
  }));
  await page.locator('#stop-camera').click();
  report.afterStop = await page.evaluate(() => window.gestureDesktopInput({type: 'move', x: 0.5, y: 0.5}));
  assert.ok(report.moves > 0);
  assert.equal(report.clicks, 1);
  assert.equal(report.clickMatchesLastMove, true);
  assert.ok(report.wheelSteps.includes(1) && report.wheelSteps.includes(-1));
  assert.equal(report.webpageTopic, 'results', 'native mouse and web click must not fire together');
  assert.equal(report.afterStop.armed, false);
  const name = 'mouse-desktop-diagnostic' + (clickMode === 'classic' ? '' : '-' + clickMode) + '.json';
  const output = path.resolve(__dirname, '../results', name);
  await fs.writeFile(output, JSON.stringify({passed: true, sendInputEnabled: false, clickMode, ...report}, null, 2));
}

(async () => {
  assert.equal(validCommand({ type: 'move', x: 0, y: 1 }), true);
  assert.equal(validCommand({ type: 'click', x: 1.1, y: 0 }), false);
  assert.equal(validCommand({ type: 'wheel', steps: 1.5 }), false);
  const cameraFixture = process.argv[2];
  const clickMode = process.argv[3] || 'classic';
  assert.ok(['classic', 'steady', 'hover'].includes(clickMode));
  if (cameraFixture) await fs.access(cameraFixture);
  const app = await launch({ diagnostic: true, headless: true, cameraFixture });
  try {
    const result = await app.page.evaluate(async () => {
      const unavailable = await window.gestureDesktopInput({ type: 'move', x: .5, y: .5 });
      const armed = await window.gestureDesktopInput({ type: 'arm' });
      const move = await window.gestureDesktopInput({ type: 'move', x: .5, y: .25 });
      const click = await window.gestureDesktopInput({ type: 'click', x: .5, y: .25 });
      const wheel = await window.gestureDesktopInput({ type: 'wheel', steps: 2 });
      const disarmed = await window.gestureDesktopInput({ type: 'disarm' });
      return { unavailable, armed, move, click, wheel, disarmed };
    });
    assert.deepEqual(result.unavailable, { armed: false, reason: 'not-armed' });
    for (const key of ['armed', 'move', 'click', 'wheel']) assert.equal(result[key].armed, true, key);
    assert.equal(result.move.diagnostic, true);
    assert.deepEqual(result.disarmed, { armed: false, reason: 'disarmed' });
    if (cameraFixture) await replayDesktop(app.page, clickMode);
    console.log('desktop binding safe diagnostic: PASS', JSON.stringify(result));
  } finally { await app.stop(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
