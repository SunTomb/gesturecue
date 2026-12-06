// Deterministic browser replay through the real detector-output entry point.
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');

async function replay(page) {
  return page.evaluate(() => {
    const target = document.querySelector('[data-mouse-topic="workflow"]');
    const rect = target.getBoundingClientRect();
    const x = (rect.right - 8) / (innerWidth - 1);
    const y = (rect.top + rect.height / 2) / (innerHeight - 1);
    const cameraX = .18 + x * .64;
    const cameraY = .16 + y * .68;
    const start = performance.now();
    let ring = false;
    const clicks = [];
    const domHits = [];
    const record = event => domHits.push(event.target.closest('[data-mouse-topic]')?.dataset.mouseTopic ?? null);
    document.addEventListener('click', record, true);
    try {
      for (let frame = 0; frame <= 10; frame++) {
        const shift = [0, 0, 0, 0, .016, .028, .035, .035, .035, .035, .035][frame];
        const box = {x: (1 - cameraX - shift) * 1000 - 65, y: cameraY * 1000 - 65, width: 130, height: 130};
        const label = frame < 6 ? 'one' : 'like';
        const result = window.GestureDemo.processDetections([{label, score: .99, box}], 1000, 1000, start + 100 * frame);
        for (const event of result.events) if (event.type === 'click') clicks.push((event.x - x) * (innerWidth - 1));
        if (frame === 3) ring = document.querySelector('#gesture-cursor').classList.contains('aim-locked');
      }
      return {ring, clicks, domHits};
    } finally { document.removeEventListener('click', record, true); }
  });
}

async function main() {
  const url = new URL(process.argv[2] || 'http://127.0.0.1:8765/');
  url.searchParams.set('mode', 'mouse');
  url.searchParams.set('aim', 'steady');
  const browser = await chromium.launch({channel: 'chrome', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}});
    await page.goto(url.href);
    await page.waitForFunction(() => window.GestureDemo);
    const steady = await replay(page);
    assert.equal(steady.ring, true);
    assert.deepEqual(steady.domHits, ['workflow']);
    assert.equal(steady.clicks.length, 1);
    assert.ok(Math.abs(steady.clicks[0]) < .01);
    await page.selectOption('#click-mode', 'classic');
    assert.equal(new URL(page.url()).searchParams.get('aim'), 'classic');
    const classic = await replay(page);
    assert.equal(classic.ring, false);
    assert.equal(classic.clicks.length, 1);
    assert.ok(Math.abs(classic.clicks[0] - 51.2) < .1);
    assert.ok(!classic.domHits.includes('workflow'));
    await page.selectOption('#click-mode', 'steady');
    await page.reload();
    assert.equal(await page.locator('#click-mode').inputValue(), 'steady');
    console.log(JSON.stringify({source: 'Synthetic detections in Chrome; no webcam', steady, classic}, null, 2));
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
