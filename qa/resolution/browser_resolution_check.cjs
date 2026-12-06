/* Measure generated fixed-shape ONNX exports in an isolated headless Chrome.
 * No camera APIs, existing Chrome debugging port, deployed web model, or
 * foreground window are accessed. */
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('../node_modules/playwright-core');

const PROJECT = path.resolve(__dirname, '..', '..');
const VENDOR = path.join(PROJECT, 'web', 'vendor');
const RESULTS = path.join(PROJECT, 'results', 'resolution');
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(p * values.length) - 1)];
const sha256 = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function fixedImages(manifest) {
  const root = path.resolve(path.dirname(manifest), '..');
  const files = (await fs.readFile(manifest, 'utf8')).split(/\r?\n/)
    .filter(row => row.trim() && !row.trim().startsWith('#')).map(row => path.resolve(root, row.trim()));
  if (files.length !== 30) throw new Error(`Expected 30 images, found ${files.length}`);
  await Promise.all(files.map(file => fs.access(file)));
  return files;
}

function type(file) {
  if (/\.(m?js)$/.test(file)) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.wasm')) return 'application/wasm';
  return 'application/octet-stream';
}

async function server() {
  const roots = {'/vendor/': VENDOR, '/models/': RESULTS};
  const instance = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      for (const [prefix, root] of Object.entries(roots)) {
        if (!url.pathname.startsWith(prefix)) continue;
        const file = path.resolve(root, decodeURIComponent(url.pathname.slice(prefix.length)));
        if (!file.startsWith(`${root}${path.sep}`)) throw new Error('Invalid asset path');
        response.writeHead(200, {'Content-Type': type(file), 'Cache-Control': 'no-store'});
        return response.end(await fs.readFile(file));
      }
      response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end('<!doctype html><title>Resolution QA</title>');
    } catch (error) { response.writeHead(404, {'Content-Type': 'text/plain'}).end(String(error.message)); }
  });
  await new Promise((resolve, reject) => { instance.once('error', reject); instance.listen(0, '127.0.0.1', resolve); });
  return {instance, url: `http://127.0.0.1:${instance.address().port}/`};
}

async function measure(page, file, size) {
  const jpeg = (await fs.readFile(file)).toString('base64');
  return page.evaluate(async ({jpeg, size}) => {
    const image = new Image(); image.src = `data:image/jpeg;base64,${jpeg}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', {willReadFrequently:true}); context.drawImage(image, 0, 0);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const infer = async () => {
      const scale = Math.min(size / canvas.width, size / canvas.height), rw = Math.round(canvas.width * scale), rh = Math.round(canvas.height * scale);
      const px = Math.floor((size - rw) / 2), py = Math.floor((size - rh) / 2), out = new Uint8ClampedArray(size * size * 4); out.fill(114);
      for (let i = 3; i < out.length; i += 4) out[i] = 255;
      const xr = canvas.width / rw, yr = canvas.height / rh;
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const sx = Math.max(0, (x + .5) * xr - .5), sy = Math.max(0, (y + .5) * yr - .5), x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(canvas.width - 1, x0 + 1), y1 = Math.min(canvas.height - 1, y0 + 1), fx = sx - x0, fy = sy - y0, dst = ((y + py) * size + x + px) * 4;
        for (let c = 0; c < 3; c++) { const top = rgba[(y0 * canvas.width + x0) * 4 + c] * (1 - fx) + rgba[(y0 * canvas.width + x1) * 4 + c] * fx, bottom = rgba[(y1 * canvas.width + x0) * 4 + c] * (1 - fx) + rgba[(y1 * canvas.width + x1) * 4 + c] * fx; out[dst + c] = Math.round(top * (1 - fy) + bottom * fy); }
      }
      const plane = size * size, input = new Float32Array(plane * 3);
      for (let p = 0; p < plane; p++) for (let c = 0; c < 3; c++) input[c * plane + p] = out[p * 4 + c] / 255;
      const output = (await window.resolution.session.run({[window.resolution.input]: new window.resolution.ort.Tensor('float32', input, [1, 3, size, size])}))[window.resolution.output];
      const anchors = output.dims[2], kept = [];
      for (let i = 0; i < anchors; i++) { let classId = 0, score = output.data[4 * anchors + i]; for (let c = 1; c < 4; c++) if (output.data[(4 + c) * anchors + i] > score) { classId = c; score = output.data[(4 + c) * anchors + i]; } if (score >= .25) { const w = output.data[2 * anchors + i], h = output.data[3 * anchors + i]; kept.push({classId, score, xyxy:[Math.max(0,(output.data[i]-w/2-px)/scale),Math.max(0,(output.data[anchors+i]-h/2-py)/scale),Math.min(canvas.width,(output.data[i]+w/2-px)/scale),Math.min(canvas.height,(output.data[anchors+i]+h/2-py)/scale)]}); } }
      kept.sort((a,b) => b.score-a.score); const detections = [];
      for (const box of kept) { const duplicate = detections.some(previous => { if (previous.classId !== box.classId) return false; const left=Math.max(previous.xyxy[0],box.xyxy[0]),top=Math.max(previous.xyxy[1],box.xyxy[1]),right=Math.min(previous.xyxy[2],box.xyxy[2]),bottom=Math.min(previous.xyxy[3],box.xyxy[3]),overlap=Math.max(0,right-left)*Math.max(0,bottom-top),union=(previous.xyxy[2]-previous.xyxy[0])*(previous.xyxy[3]-previous.xyxy[1])+(box.xyxy[2]-box.xyxy[0])*(box.xyxy[3]-box.xyxy[1])-overlap; return overlap / Math.max(union, 1e-9) > .45; }); if (!duplicate) detections.push(box); }
      return detections;
    };
    await infer(); const start = performance.now(); const detections = await infer();
    return {width:canvas.width, height:canvas.height, inferenceMs:performance.now()-start, detections};
  }, {jpeg, size});
}

async function main() {
  const manifest = path.resolve(process.argv[2] || path.join(PROJECT, 'data/hagrid/manifests/val_fixed_30.txt'));
  const sizes = (process.argv[3] || '320,416').split(',').map(Number);
  if (!sizes.every(size => size === 320 || size === 416)) throw new Error('Sizes must be 320 and/or 416');
  const files = await fixedImages(manifest), {instance, url} = await server();
  const browser = await chromium.launch({channel:'chrome', headless:true, args:['--disable-background-timer-throttling','--disable-renderer-backgrounding']});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:720}}); await page.goto(url, {waitUntil:'domcontentloaded'});
    for (const size of sizes) {
      const setup = await page.evaluate(async size => { const ort = await import('/vendor/ort.wasm.min.mjs'); ort.env.wasm.wasmPaths = new URL('/vendor/', location.href).href; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; const session = await ort.InferenceSession.create(`/models/gesture-${size}.onnx`, {executionProviders:['wasm']}); window.resolution = {ort, session, input:session.inputNames[0], output:session.outputNames[0]}; return {inputNames:session.inputNames, outputNames:session.outputNames}; }, size);
      const rows = []; for (const file of files) rows.push({image:path.basename(file), ...await measure(page, file, size)});
      await page.evaluate(() => window.resolution.session.release()); const times = rows.map(row => row.inferenceMs), model = `gesture-${size}.onnx`;
      const report = {experiment:'frozen-checkpoint-resolution-browser', sample:'val_fixed_30', sampleCount:rows.length, resolution:size, model, modelSha256:await sha256(path.join(RESULTS, model)), browser:'isolated headless Chrome (Playwright temporary profile)', backend:'WASM single-thread', timingScope:'letterbox + RGB/NCHW + ONNX run + decode/NMS; one warm-up per image excluded', setup, summaryMs:{mean:times.reduce((a,b)=>a+b,0)/times.length, median:percentile(times,.5), p95:percentile(times,.95), min:Math.min(...times), max:Math.max(...times)}, rows};
      await fs.writeFile(path.join(RESULTS, `fixed-30-browser-wasm-${size}.json`), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify({size, ...report.summaryMs}));
    }
  } finally { await browser.close(); await new Promise(resolve => instance.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
