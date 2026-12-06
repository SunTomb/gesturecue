#!/usr/bin/env node
/* Local-only launcher. The browser binding is the sole bridge to native input. */
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('../qa/node_modules/playwright-core');

const ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(ROOT, 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.svg': 'image/svg+xml' };

function parseArgs(argv) {
  return { diagnostic: argv.includes('--diagnostic'), headless: argv.includes('--headless') };
}
function localServer() {
  const server = http.createServer((req, res) => {
    let filename;
    try {
      const raw = new URL(req.url, 'http://127.0.0.1').pathname;
      const relative = decodeURIComponent(raw === '/' ? '/index.html' : raw);
      filename = path.resolve(WEB_ROOT, `.${relative}`);
    } catch { res.writeHead(400).end('Bad request'); return; }
    if (!filename.startsWith(WEB_ROOT + path.sep)) { res.writeHead(403).end('Forbidden'); return; }
    fs.stat(filename, (error, stat) => {
      if (error || !stat.isFile()) { res.writeHead(404).end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filename).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
      const stream = fs.createReadStream(filename);
      stream.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
      stream.pipe(res);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}
function startNative(diagnostic, onEvent) {
  const python = process.env.GESTURE_DESKTOP_PYTHON || 'python';
  const child = spawn(python, [path.join(__dirname, 'native_input.py'), '--stdio', ...(diagnostic ? ['--diagnostic'] : [])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const pending = new Map(); let buffer = ''; let closed = false;
  const fail = error => {
    if (closed) return;
    closed = true;
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error); }
    pending.clear();
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (;;) {
      const at = buffer.indexOf('\n');
      if (at < 0) break;
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      try {
        const message = JSON.parse(line);
        if (message.id && pending.has(message.id)) {
          const { id, ...reply } = message;
          const request = pending.get(id); clearTimeout(request.timer); pending.delete(id);
          request.resolve(reply);
        } else onEvent(message);
      } catch { /* child must only write protocol JSON */ }
    }
  });
  child.stderr.on('data', chunk => process.stderr.write(`[native] ${chunk}`));
  child.on('error', error => fail(error));
  child.on('exit', code => fail(new Error(`native adapter exited (${code})`)));
  child.stdin.on('error', error => fail(error));
  return {
    request(command) {
      if (closed) return Promise.reject(new Error('native adapter unavailable'));
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('native adapter did not reply')); }, 15000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, command })}\n`, error => { if (error) fail(error); });
      });
    },
    close() { if (!closed) { closed = true; child.kill(); } },
  };
}
function validCommand(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!['arm', 'disarm', 'move', 'click', 'wheel'].includes(value.type)) return false;
  if (['move', 'click'].includes(value.type)) return Number.isFinite(value.x) && value.x >= 0 && value.x <= 1 && Number.isFinite(value.y) && value.y >= 0 && value.y <= 1;
  return value.type !== 'wheel' || (Number.isInteger(value.steps) && value.steps >= -120 && value.steps <= 120);
}
async function launch(options = parseArgs(process.argv.slice(2))) {
  const profile = await fsp.mkdtemp(path.join(os.tmpdir(), 'gesture-desktop-'));
  let server, url, native, context, page, stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await native?.request({ type: 'disarm' }).catch(() => {});
    native?.close();
    await context?.close().catch(() => {});
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    if (path.dirname(profile) === path.resolve(os.tmpdir()) &&
        /^gesture-desktop-[\w-]+$/.test(path.basename(profile))) {
      await fsp.rm(profile, { recursive: true, force: true });
    }
  };
  try {
    ({ server, url } = await localServer());
    native = startNative(options.diagnostic, async event => {
      if (page && event.event === 'native-paused') await page.evaluate(detail => {
        window.dispatchEvent(new CustomEvent('gesture-desktop-status', { detail }));
        window.dispatchEvent(new CustomEvent('gesture-desktop-paused', { detail }));
      }, event).catch(() => {});
    });
    // Fail early if Python/Win32 setup could not start, still with input off.
    await native.request({ type: 'disarm' });
    const chromeArgs = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--autoplay-policy=no-user-gesture-required'];
    if (options.diagnostic && options.cameraFixture) {
      chromeArgs.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        '--use-file-for-fake-video-capture=' + path.resolve(options.cameraFixture));
    }
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome', headless: options.headless, args: chromeArgs,
      viewport: options.headless ? { width: 1440, height: 900 } : null,
    });
    context.once('close', () => { stop().catch(() => {}); });
    page = context.pages()[0] || await context.newPage();
    await page.exposeBinding('gestureDesktopInput', async ({ page: sourcePage, frame }, command) => {
      const source = new URL(frame.url());
      if (sourcePage !== page || frame !== page.mainFrame() ||
          source.origin !== new URL(url).origin || !['/', '/index.html'].includes(source.pathname))
        return { armed: false, reason: 'untrusted-frame' };
      if (!validCommand(command)) return { armed: false, reason: 'invalid-command' };
      try { return await native.request(command); }
      catch { return { armed: false, reason: 'native-unavailable' }; }
    });
    await page.goto(`${url}?mode=mouse`, { waitUntil: 'domcontentloaded' });
    await page.locator('#mode-mouse[aria-pressed="true"]').waitFor();
    return { url, page, stop };
  } catch (error) { await stop(); throw error; }
}
if (require.main === module) launch().then(({ url, stop }) => { console.log(`Gesture desktop mode: ${url}`); console.log('Native input is OFF. Enable it from the page; physical Esc immediately pauses it.'); process.once('SIGINT', () => stop().finally(() => process.exit())); process.once('SIGTERM', () => stop().finally(() => process.exit())); }).catch(error => { console.error(error.stack || error); process.exitCode = 1; });
module.exports = { launch, validCommand };
