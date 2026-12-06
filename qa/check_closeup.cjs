// Paired check on the largest single-hand validation boxes for each requested class.
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright-core');

const dataset = path.join(__dirname, '../data/hagrid');
const labels = path.join(dataset, 'labels/val');
const count = 60;
function examples(id) {
  const selected = [];
  for (const file of fs.readdirSync(labels)) {
    const tokens = fs.readFileSync(path.join(labels,file), 'utf8').trim().split(/\s+/).map(Number);
    if (tokens.length !== 5 || tokens[0] !== id) continue;
    selected.push({file: file.replace(/\.txt$/, '.jpg'), box: tokens.slice(1), area: tokens[3]*tokens[4]});
  }
  return selected.sort((a,b) => b.area-a.area || a.file.localeCompare(b.file)).slice(0,count);
}

async function main() {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:8765/');
    await page.evaluate(async () => {
      const {GestureInference} = await import('./inference.js');
      window.qaModel = new GestureInference();
      await window.qaModel.initialize();
    });
    for (const [label,id] of [['other',3],['one',2]]) {
      const rows = examples(id);
      const totals = {label, images:rows.length, basePointing:0, newPointing:0, added:0, removed:0, beforeAnyOne:0, afterAnyOne:0};
      for (const row of rows) {
        const jpeg = fs.readFileSync(path.join(dataset,'images/val',row.file)).toString('base64');
        const [before,after,anyBefore,anyAfter] = await page.evaluate(async ({jpeg, box}) => {
          const {CameraPointer} = await import('./camera-pointer.js');
          const {iou,inferSource} = await import('./inference.js');
          const img = new Image();
          img.src = 'data:image/jpeg;base64,' + jpeg;
          await img.decode();
          const canvas = document.createElement('canvas');
          const w=canvas.width=img.naturalWidth, h=canvas.height=img.naturalHeight;
          const ctx=canvas.getContext('2d',{willReadFrequently:true});
          ctx.drawImage(img,0,0);
          const [cx,cy,bw,bh]=box;
          const truth={x:(cx-bw/2)*w,y:(cy-bh/2)*h,width:bw*w,height:bh*h};
          const isPointing = hits => hits.some(hit => hit.label==='one' && iou(hit.box,truth)>=.5);
          const base=await inferSource(window.qaModel,ctx.getImageData(0,0,w,h),w,h);
          const improved=await new CameraPointer().detect(window.qaModel,canvas,0);
          return [isPointing(base),isPointing(improved),base.some(d=>d.label==='one'),improved.some(d=>d.label==='one')];
        }, {jpeg, box:row.box});
        totals.basePointing += Number(before);
        totals.newPointing += Number(after);
        totals.added += Number(after && !before);
        totals.removed += Number(before && !after);
        totals.beforeAnyOne += Number(anyBefore);
        totals.afterAnyOne += Number(anyAfter);
      }
      console.log(JSON.stringify(totals));
    }
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
