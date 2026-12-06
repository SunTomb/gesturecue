// Replay actual validation photos via Chrome's fake webcam and the deployed ONNX.
// Topic clicks are observed browser events; this never invokes the mouse controller.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const predictionFile = path.join(root, 'results', 'baseline-browser-webgpu.json');
const images = path.join(root, 'data', 'hagrid', 'images', 'val');
const url = process.argv[2] || 'http://127.0.0.1:8765/';
const clickMode = 'hover';
const output = path.join(root, 'results', 'mouse-camera-replay-hover.json');
const fixture = path.join(root, '.cache', 'mouse-camera-hover.y4m');
const chromeArgs = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--autoplay-policy=no-user-gesture-required'];

const toHand = (point, zone) => [zone.left + point.x * zone.width, zone.top + point.y * zone.height];

async function chooseTarget() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: chromeArgs });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.GestureDemo));
    await page.locator('#mode-mouse').click();
    await page.locator('[data-mouse-topic="workflow"]').waitFor({state:'visible'});
    return await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('[data-mouse-topic]')];
      const button = buttons.find(item => item.getAttribute('aria-pressed') !== 'true') || buttons[0];
      if (!button) throw new Error('No [data-mouse-topic] button');
      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height) throw new Error('Selected mouse topic is invisible');
      return { index: buttons.indexOf(button), topic: button.dataset.mouseTopic, zone: window.GestureDemo.getState().zone,
        viewport: { x: (rect.left + rect.width / 2) / innerWidth, y: (rect.top + rect.height / 2) / innerHeight } };
    });
  } finally { await browser.close(); }
}

function buildFixture(target) {
  const hand = toHand(target.viewport, target.zone);
  const run = spawnSync('python', [path.join(root, 'qa', 'build_mouse_camera_fixture.py'),
    predictionFile, images, fixture, '--pointer', String(hand[0]), String(hand[1]), '--hover'],
  { cwd: root, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`Fixture creation failed:\n${run.stdout}\n${run.stderr}`);
  return hand;
}

async function replay(target, hand) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: [...chromeArgs,
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-video-capture=' + fixture] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', error => console.error('pageerror:', error.message));
    await page.addInitScript(() => {
      window.__mouseReplay = { clicks: [], scrolls: [], wheels: [], slides: [] };
      document.addEventListener('click', event => {
        const button = event.target.closest?.('[data-mouse-topic]');
        if (button) window.__mouseReplay.clicks.push({ topic: button.dataset.mouseTopic,
          at: performance.now(), trusted: event.isTrusted });
      }, true);
      addEventListener('DOMContentLoaded', () => {
        const reader = document.querySelector('#mouse-reader');
        reader?.addEventListener('scroll', () => window.__mouseReplay.scrolls.push({ top: reader.scrollTop, at: performance.now() }));
        reader?.addEventListener('wheel', event => window.__mouseReplay.wheels.push(event.deltaY));
        const index = document.querySelector('#slide-index');
        const recordPage = () => {
          const page = index.textContent.trim();
          if (window.__mouseReplay.slides.at(-1) !== page) window.__mouseReplay.slides.push(page);
        };
        recordPage();
        new MutationObserver(recordPage).observe(index, {childList: true, characterData: true, subtree: true});
      });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.GestureDemo));
    await page.locator('#mode-mouse').click();
    await page.locator('[data-mouse-topic="workflow"]').waitFor({state:'visible'});
    const initial = await page.evaluate(index => {
      const reader = document.querySelector('#mouse-reader');
      const target = [...document.querySelectorAll('[data-mouse-topic]')][index];
      if (!reader || reader.scrollHeight <= reader.clientHeight) throw new Error('#mouse-reader is not scrollable');
      reader.scrollTop = Math.round((reader.scrollHeight - reader.clientHeight) * .42);
      return { scroll: reader.scrollTop, topic: target?.dataset.mouseTopic,
        slide: document.querySelector('#slide-index')?.textContent.trim() || null };
    }, target.index);
    await page.locator('#start-camera').click();
    await page.waitForFunction(() => document.querySelector('#camera-video')?.srcObject?.getTracks?.().length > 0, null, { timeout: 15000 });
    // The fixture has five seconds of blank initialization and ten seconds of held gestures.
    await page.waitForTimeout(17000);
    const observed = await page.evaluate(index => {
      const target = [...document.querySelectorAll('[data-mouse-topic]')][index];
      const key = target?.dataset.mouseTopic;
      const panel = key && document.querySelector(`[data-topic-panel="${CSS.escape(key)}"]`);
      const reader = document.querySelector('#mouse-reader');
      return { backend: document.querySelector('#backend-status')?.textContent || null,
        wheels: window.__mouseReplay.wheels, slideHistory: window.__mouseReplay.slides,
        status: document.querySelector('#status-text')?.textContent || null,
        clicks: window.__mouseReplay.clicks, scrolls: window.__mouseReplay.scrolls,
        finalScroll: reader?.scrollTop ?? null, pressed: target?.getAttribute('aria-pressed') || null,
        panelVisible: Boolean(panel && !panel.hidden), feedback: document.querySelector('#mouse-feedback')?.textContent.trim() || null,
        slide: document.querySelector('#slide-index')?.textContent.trim() || null,
        tracks: document.querySelector('#camera-video')?.srcObject?.getTracks?.().length || 0 };
    }, target.index);
    await page.locator('#stop-camera').click({ timeout: 5000 });
    await page.waitForFunction(() => !document.querySelector('#camera-video')?.srcObject);
    const matchingClicks = observed.clicks.filter(click => click.topic === initial.topic);
    // The real topic click resets its panel to top.  Only judge wheel travel
    // after that click; the pre-replay mid-scroll is just boundary headroom.
    const postClick = observed.scrolls.filter(item => item.at >= (matchingClicks[0]?.at ?? Infinity));
    const samples = postClick.map(item => item.top);
    const maximum = Math.max(0, ...samples);
    const afterMaximum = samples.slice(samples.indexOf(maximum) + 1);
    const minimumAfterDown = afterMaximum.length ? Math.min(...afterMaximum) : maximum;
    const clickedOnce = matchingClicks.length === 1 && observed.clicks.length === 1;
    const slideStayed = observed.slideHistory.length === 1 && observed.slideHistory[0] === initial.slide;
    const down = maximum > 5 && observed.wheels.some(delta => delta > 0);
    const up = minimumAfterDown < maximum - 5 && observed.wheels.some(delta => delta < 0);
    return {
      passed: clickedOnce && observed.panelVisible && observed.pressed === 'true' && down && up && slideStayed,
      source: 'Chrome fake webcam + deployed browser ONNX inference',
      clickMode,
      target: { ...target, handCameraNormalized: hand },
      checks: { actualTopicClicks: observed.clicks.length, noRepeatedClick: clickedOnce,
        matchingPanelVisible: observed.panelVisible, targetPressed: observed.pressed === 'true',
        scrollDownObserved: down, scrollUpObservedAfterDown: up, noUnintendedSlideChange: slideStayed },
      scroll: { initial: initial.scroll, maximum, minimumAfterDown, samples: observed.scrolls, postClick }, ...observed,
    };
  } finally { await browser.close(); }
}

async function main() {
  const target = await chooseTarget();
  const hand = buildFixture(target);
  const result = await replay(target, hand);
  await fs.writeFile(output, JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
