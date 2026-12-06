// Synthetic browser smoke check for the recorder UI.  It does not ask for a
// camera, a screen or a recording: getDisplayMedia is a counter-only fixture.
const fs = require('node:fs/promises');
const { chromium } = require('playwright-core');

async function main() {
  const [output, url = 'http://127.0.0.1:8765/'] = process.argv.slice(2);
  if (!output) throw new Error('Usage: node recording_ui_check.cjs output.json [url]');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => {
      window.__syntheticDisplayCalls = 0;
      const fixture = async () => {
        window.__syntheticDisplayCalls += 1;
        throw new DOMException('Fixture must never be called by an untrusted click', 'NotAllowedError');
      };
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: fixture });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const result = await page.evaluate(() => {
      const folder = document.querySelector('#choose-recording-folder');
      const start = document.querySelector('#start-recording');
      const stop = document.querySelector('#stop-recording');
      // A script-generated event is intentionally untrusted.  The application
      // must ignore it so it cannot start system capture without a person.
      start.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return {
        fixture: 'synthetic-browser-no-capture',
        controlsPresent: Boolean(folder && start && stop),
        folderInitiallyEnabled: !folder.disabled,
        startInitiallyDisabled: start.disabled,
        stopInitiallyDisabled: stop.disabled,
        displayCalls: window.__syntheticDisplayCalls,
        status: document.querySelector('#recording-status').textContent.trim(),
      };
    });
    result.passed = result.controlsPresent && result.folderInitiallyEnabled &&
      result.startInitiallyDisabled && result.stopInitiallyDisabled && result.displayCalls === 0;
    await fs.writeFile(output, JSON.stringify(result, null, 2), 'utf8');
    if (!result.passed) process.exitCode = 1;
    console.log(result);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
