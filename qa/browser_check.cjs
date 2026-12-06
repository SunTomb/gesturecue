// Run with Node and playwright-core installed. Chrome uses an isolated browser profile.
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright-core");
const { performance } = require("node:perf_hooks");

async function compareImages(page, source) {
  const stat = await fs.stat(source);
  let files;
  if (stat.isDirectory()) {
    files = (await fs.readdir(source)).filter(name => /\.jpe?g$/i.test(name))
      .sort().map(name => path.join(source, name));
  } else {
    const datasetRoot = path.resolve(path.dirname(source), "..");
    const lines = (await fs.readFile(source, "utf8")).split(/\r?\n/);
    files = lines.map(s => s.trim()).filter(s => s && !s.startsWith("#"))
      .map(s => path.resolve(datasetRoot, s));
  }
  if (!files.length) throw new Error("No validation photos found");
  const backend = await page.evaluate(async () => {
    const { GestureInference } = await import("./inference.js");
    window.checkDetector = new GestureInference();
    return window.checkDetector.initialize();
  });
  const rows = [];
  for (const file of files) {
    const image = path.basename(file);
    const base64 = (await fs.readFile(file)).toString("base64");
    const prediction = await page.evaluate(async data => {
      const photo = new Image();
      photo.src = "data:image/jpeg;base64," + data;
      await photo.decode();
      const canvas = document.createElement("canvas");
      canvas.width = photo.naturalWidth;
      canvas.height = photo.naturalHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(photo, 0, 0);
      const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const started = performance.now();
      const detected = await window.checkDetector.infer(rgba, canvas.width, canvas.height, 0.25);
      return {
        frameProcessingMs: performance.now() - started,
        backend: window.checkDetector.backend,
        detections: detected.map(({classId, score, box}) => ({
          classId, score, xyxy: [box.x, box.y, box.x + box.width, box.y + box.height]
        })),
      };
    }, base64);
    rows.push({ image, ...prediction });
  }
  const actualBackend = await page.evaluate(async () => {
    const used = window.checkDetector.backend;
    await window.checkDetector.release();
    return used;
  });
  console.log("Images:", files.length, "initial backend:", backend, "used:", actualBackend);
  return rows;
}

async function exerciseCamera(page) {
  await page.evaluate(() => {
    const index = document.querySelector("#slide-index");
    const read = () => index.textContent.trim();
    window.slideChanges = [read()];
    new MutationObserver(() => {
      if (read() !== window.slideChanges.at(-1)) window.slideChanges.push(read());
    }).observe(index, { childList: true, characterData: true, subtree: true });
  });
  await page.locator("#start-camera").click();
  const until = performance.now() + 90000;
  let changes = [], pointerSeen = false, backend;
  while (performance.now() < until) {
    await page.waitForTimeout(80);
    const state = await page.evaluate(() => {
      const cursor = document.querySelector("#gesture-cursor");
      const css = getComputedStyle(cursor);
      return {
        changes: [...window.slideChanges],
        pointer: cursor.classList.contains("visible") && !cursor.hidden &&
          css.display !== "none" && css.visibility !== "hidden" && Number(css.opacity) > 0 &&
          cursor.getBoundingClientRect().width > 0 && cursor.getBoundingClientRect().height > 0,
        backend: document.querySelector("#backend-status").textContent,
      };
    });
    changes = state.changes;
    backend = state.backend;
    if (changes.length >= 4 && state.pointer) pointerSeen = true;
    if (changes.length > 4 || pointerSeen) break;
  }
  const beforeStop = await page.locator("#status-text").innerText();
  const tracks = await page.evaluate(() => {
    window.checkedTracks = document.querySelector("#camera-video").srcObject?.getTracks() || [];
    return window.checkedTracks.length;
  });
  await page.locator("#stop-camera").click({timeout: 5000});
  await page.waitForFunction(() => window.checkedTracks.every(track => track.readyState === "ended"));
  const observed = changes.map(s => Number(s.match(/\d+/)?.[0]));
  const passed = observed.join(",") === "1,2,3,2" && pointerSeen && tracks > 0;
  return { passed, backend, changes, pointerSeen, releasedTracks: tracks, beforeStop };
}

async function main() {
  const [mode, input, output, url = "http://127.0.0.1:8765/"] = process.argv.slice(2);
  if (!["images", "camera"].includes(mode) || !input || !output) {
    throw new Error("Usage: node browser_check.cjs images|camera image-folder|clip.y4m output.json [url]");
  }
  const args = ["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--autoplay-policy=no-user-gesture-required"];
  if (mode === "camera") args.push("--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--use-file-for-fake-video-capture=" + path.resolve(input));
  const browser = await chromium.launch({ channel: "chrome", headless: true, args });
  try {
    const page = await browser.newPage({ viewport: {width: 1440, height: 900} });
    if (process.env.GESTURE_QA_WASM_ONLY === "1") {
      // Exercise the normal fallback by simulating a browser without WebGPU.
      await page.addInitScript(() => Object.defineProperty(navigator, "gpu", {value: undefined}));
    }
    page.on("pageerror", e => console.error(e.message));
    await page.goto(url, {waitUntil: "domcontentloaded"});
    const result = mode === "images" ? await compareImages(page, input) : await exerciseCamera(page);
    await fs.writeFile(output, JSON.stringify(result, null, 2), "utf8");
    if (mode === "camera") {
      console.log(result);
      if (!result.passed) process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
