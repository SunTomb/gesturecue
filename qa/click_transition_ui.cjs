// Check that bookmarked confirmation modes no longer expose or trigger thumb clicks.
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');
async function main() {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage();
    for (const oldMode of ['classic','steady']) {
      const url = new URL(process.argv[2] || 'http://127.0.0.1:8765/');
      url.searchParams.set('mode','mouse');
      url.searchParams.set('aim',oldMode);
      await page.goto(url.href);
      await page.waitForFunction(() => window.GestureDemo);
      assert.equal(await page.locator('#click-mode').count(),0);
      const events = await page.evaluate(() => {
        const events = [];
        for (let t=0;t<=1000;t+=100) {
          const label = t < 400 ? 'one' : 'like';
          const r = window.GestureDemo.processDetections([{label,score:.99,box:{x:240,y:180,width:100,height:100}}],640,480,t);
          events.push(...r.events.map(e=>e.type));
        }
        return events;
      });
      assert.ok(events.includes('move'));
      assert.ok(!events.includes('click'));
    }
    console.log('Both legacy bookmarks use hover-only mouse controls.');
  } finally { await browser.close(); }
}
main().catch(error => {console.error(error);process.exitCode=1;});
