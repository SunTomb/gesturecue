const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');

async function main() {
  const url = new URL(process.argv[2] || 'http://127.0.0.1:8765/');
  url.search = '?mode=mouse&aim=hover&reach=short';
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    await page.goto(url.href);
    await page.waitForFunction(() => window.GestureDemo);
    const report = await page.evaluate(() => {
      const {zone} = window.GestureDemo.getState();
      const cursor = document.querySelector('#gesture-cursor');
      const clicked = [];
      document.addEventListener('click', event => {
        const button = event.target.closest('[data-mouse-topic]');
        if (button) clicked.push(button.dataset.mouseTopic);
      });
      let t = 0, px = .5, py = .5;
      function observe(x, y) {
        const cx = (1-zone.left-zone.width*x)*1000, cy = (zone.top+zone.height*y)*1000;
        const hand = {label:'one',score:.99,box:{x:cx-70,y:cy-70,width:140,height:140}};
        t += 100;
        const result = window.GestureDemo.processDetections([hand], 1000, 1000, t);
        if (!result.selected) throw Error('Input track lost');
        px=x; py=y;
        return result.state.pointer;
      }
      function move(x,y) {
        const sx = px, sy = py;
        const steps = Math.max(1, Math.ceil(Math.hypot(x-sx,y-sy)/.09));
        for (let i=1; i<=steps; i++) observe(sx+(x-sx)*i/steps, sy+(y-sy)*i/steps);
      }
      const edgeReads = [];
      for (const y of [-.01,1.01]) {
        move(.5,y);
        edgeReads.push(parseFloat(cursor.style.top));
      }
      const button = document.querySelector('[data-mouse-topic="workflow"]').getBoundingClientRect();
      const x = (button.left+button.width/2)/(innerWidth-1), y = (button.top+button.height/2)/(innerHeight-1);
      move(x,y);
      for (let i=0; i<15; i++) observe(x+(i%2? .005: -.005),y);
      const before=cursor.style.left;
      observe(x+.025,y);
      const movesAfterClick=cursor.style.left!==before;
      const target=document.querySelector('[data-mouse-topic="limits"]').getBoundingClientRect();
      const endX=(target.left+target.width/2)/(innerWidth-1);
      move(endX,y);
      for (let i=0;i<17;i++) observe(endX,y);
      return {edgeReads,lastRow:innerHeight-1,clicked,movesAfterClick,source:'Chrome, synthetic one-finger detections'};
    });
    assert.deepEqual(report.edgeReads,[0, report.lastRow]);
    assert.deepEqual(report.clicked,['workflow','limits']);
    assert.ok(report.movesAfterClick);
    await page.selectOption('#vertical-reach','wide');
    await page.reload();
    assert.equal(await page.locator('#vertical-reach').inputValue(),'wide');
    console.log(JSON.stringify(report));
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
