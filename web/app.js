import { GestureInference, inferSource, iou } from './inference.js';
import { createMouseState, pointerZone, screenPoint, stepHover, stepMouse } from './mouse.js';
import {
  createControlState,
  selectTrackedDetection,
  stepControl,
} from './control.js';
import { MIN_RECORDING_SECONDS, ScreenDemoRecorder } from './recording.js';

const $ = (selector) => document.querySelector(selector);
const query = new URLSearchParams(location.search);
const initialAim = ['classic', 'steady'].includes(query.get('aim')) ? query.get('aim') : 'hover';
const defaultReach = mode => mode === 'hover' ? 'short' : 'standard';
const initialReach = ['short','standard','wide'].includes(query.get('reach')) ? query.get('reach') : defaultReach(initialAim);
const elements = {
  video: $('#camera-video'),
  overlay: $('#overlay'),
  frame: $('#frame-canvas'),
  empty: $('#camera-empty'),
  start: $('#start-camera'),
  stop: $('#stop-camera'),
  retry: $('#retry-camera'),
  status: $('#status-text'),
  backend: $('#backend-status'),
  signal: $('#signal-dot'),
  detection: $('#detection-text'),
  control: $('#control-state'),
  recent: $('#recent-command'),
  cursor: $('#gesture-cursor'),
  pageIndex: $('#slide-index'),
  pageFeedback: $('#page-feedback'),
  previous: $('#previous-page'),
  next: $('#next-page'),
  fps: $('#fps-text'),
  slides: [...document.querySelectorAll('.slide')],
  mouseMode: $('#mode-mouse'),
  presentMode: $('#mode-present'),
  mouseWorkspace: $('#mouse-workspace'),
  reader: $('#mouse-reader'),
  desktop: $('#desktop-toggle'),
  recordingFolder: $('#choose-recording-folder'),
  recordingStart: $('#start-recording'),
  recordingStop: $('#stop-recording'),
  recordingStatus: $('#recording-status'),
};
const runtime = {
  detector: null,
  stream: null,
  running: false,
  frameTask: null,
  operation: 0,
  controlState: createControlState(),
  trackedBox: null,
  lastTrackedAt: 0,
  activePage: 0,
  pointer: null,
  mode: 'present',
  mouse: createMouseState(),
  clickMode: initialAim,
  zone: pointerZone('center', initialReach),
  hoverClick: null,
  hover: null,
  nativeArmed: false,
  nativeVersion: 0,
  nativeTask: null,
  fps: { count: 0, started: 0 },
  recorder: null,
};
const controlConfig = { stableMs: 400, releaseMs: 250, missingGraceMs: 180 };

function setStatus(message, mode = 'idle') {
  elements.status.textContent = message;
  elements.signal.className = `signal-dot${mode === 'running' ? ' running' : mode === 'error' ? ' error' : ''}`;
}
function setControls(active, retry = false) {
  elements.start.disabled = active;
  elements.stop.disabled = !active;
  elements.retry.hidden = !retry;
  syncRecordingControls();
}

function syncRecordingControls(state = null) {
  const capture = state ?? { phase: runtime.recorder?.phase ?? 'idle', seconds: 0 };
  const recording = capture.phase === 'recording' || capture.phase === 'stopping';
  const preparing = capture.phase === 'preparing' || capture.phase === 'choosing-directory';
  elements.recordingFolder.disabled = recording || preparing;
  elements.recordingStart.disabled = !runtime.running || recording || preparing;
  elements.recordingStop.disabled = capture.phase !== 'recording' || capture.seconds < MIN_RECORDING_SECONDS;
  if (capture.message) elements.recordingStatus.textContent = capture.message;
  if (capture.phase === 'recording') {
    elements.recordingStart.textContent = `录制中 ${capture.seconds.toFixed(1)} 秒 / 120 秒`;
    elements.recordingStop.textContent = capture.seconds < MIN_RECORDING_SECONDS
      ? `至少录满 ${MIN_RECORDING_SECONDS} 秒`
      : '停止并保存';
  } else {
    elements.recordingStart.textContent = '开始录制（共享当前标签页）';
    elements.recordingStop.textContent = '停止并保存';
  }
}

function setupRecorder() {
  runtime.recorder = new ScreenDemoRecorder({
    onState: (state) => syncRecordingControls(state),
  });
  syncRecordingControls();
}
function phaseLabel(phase) {
  return (
    {
      neutral: '中性',
      arming: '稳定计时',
      locked: '已锁定，等待松手',
      'release-pending': '确认松手',
      pointer: '指针模式',
      conflict: '冲突抑制',
    }[phase] ?? phase
  );
}
function setPage(page, source = '手动操作') {
  const target = Math.max(0, Math.min(elements.slides.length - 1, page));
  const changed = target !== runtime.activePage;
  runtime.activePage = target;
  elements.slides.forEach((slide, index) =>
    slide.classList.toggle('is-active', index === target)
  );
  elements.pageIndex.textContent = `${String(target + 1).padStart(2, '0')} / ${String(elements.slides.length).padStart(2, '0')}`;
  elements.pageFeedback.textContent = changed
    ? `${source}：第 ${target + 1} 页`
    : `已在第 ${target + 1} 页`;
  return changed;
}
function resizeCanvases(width, height) {
  [elements.overlay, elements.frame].forEach((canvas) => {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  });
}
function drawDetections(detections, sourceWidth, sourceHeight, tracked) {
  const context = elements.overlay.getContext('2d');
  context.clearRect(0, 0, sourceWidth, sourceHeight);
  if (runtime.mode === 'mouse') {
    const zone = runtime.zone;
    context.save();
    context.setLineDash([6, 5]);
    context.lineWidth = 2;
    context.strokeStyle = 'rgba(255,255,255,.8)';
    context.strokeRect(zone.left * sourceWidth, zone.top * sourceHeight,
      zone.width * sourceWidth, zone.height * sourceHeight);
    context.restore();
  }
  context.lineWidth = Math.max(2, sourceWidth / 280);
  context.font = `${Math.max(13, sourceWidth / 32)}px ui-monospace, monospace`;
  detections.forEach((detection) => {
    const { x, y, width, height } = detection.box;
    const mirroredX = sourceWidth - x - width;
    const color = detection.label === 'other' ? '#9aa4b1' : '#efbb4c';
    const label = `${detection.label} ${(detection.score * 100).toFixed(0)}%`;
    context.strokeStyle = color;
    context.fillStyle = color;
    context.strokeRect(mirroredX, y, width, height);
    context.fillRect(
      mirroredX,
      Math.max(0, y - 23),
      context.measureText(label).width + 10,
      22
    );
    context.fillStyle = '#172033';
    context.fillText(label, mirroredX + 5, Math.max(16, y - 7));
  });
  if (runtime.mode === 'mouse' && tracked?.label === 'one') {
    const point = handCenter(tracked.box, sourceWidth, sourceHeight);
    context.beginPath();
    context.arc(point.x * sourceWidth, point.y * sourceHeight, 5, 0, 2 * Math.PI);
    context.fillStyle = '#3af0bc';
    context.strokeStyle = '#172033';
    context.lineWidth = 2;
    context.fill();
    context.stroke();
  }
}
function drawPointer(point, locked = false, progress = null) {
  elements.cursor.classList.toggle('visible', Boolean(point));
  elements.cursor.classList.toggle('aim-locked', Boolean(point) && locked);
  elements.cursor.classList.toggle('timing', Boolean(point) && progress !== null);
  if (progress !== null) elements.cursor.style.setProperty('--dwell-angle', (progress * 360) + 'deg');
  if (!point) return;
  elements.cursor.style.left = `${point.x * (innerWidth - 1)}px`;
  elements.cursor.style.top = `${point.y * (innerHeight - 1)}px`;
}
function updatePointer(detection, sourceWidth, sourceHeight) {
  if (!detection || detection.label !== 'one') {
    drawPointer(null);
    runtime.pointer = null;
    return;
  }
  const target = screenPoint(handCenter(detection.box, sourceWidth, sourceHeight), runtime.zone);
  runtime.pointer = runtime.pointer
    ? {
        x: runtime.pointer.x * 0.72 + target.x * 0.28,
        y: runtime.pointer.y * 0.72 + target.y * 0.28,
      }
    : target;
  if (target.y === 0 || target.y === 1) runtime.pointer.y = target.y;
  drawPointer(runtime.pointer);
}

function handCenter(box, width, height) {
  return { x: 1 - (box.x + box.width / 2) / width, y: (box.y + box.height / 2) / height };
}

function hitAt(point) {
  if (!point) return null;
  return document.elementFromPoint(point.x * (innerWidth - 1), point.y * (innerHeight - 1));
}

function setHover(control) {
  if (runtime.hover === control) return;
  runtime.hover?.classList.remove('gesture-hover');
  runtime.hover = control;
  control?.classList.add('gesture-hover');
}

function syncDesktopButton() {
  elements.desktop.hidden = runtime.mode !== 'mouse' || typeof window.gestureDesktopInput !== 'function';
  elements.desktop.disabled = !runtime.running;
  elements.desktop.setAttribute('aria-pressed', String(runtime.nativeArmed));
  elements.desktop.textContent = runtime.nativeArmed ? '暂停系统鼠标（Esc）' : '启用系统鼠标';
  updateAimHelp();
}

function disarmDesktop() {
  runtime.nativeVersion++;
  runtime.nativeArmed = false;
  syncDesktopButton();
  if (typeof window.gestureDesktopInput === 'function')
    window.gestureDesktopInput({type: 'disarm'}).catch(() => {});
}

function clearMouse() {
  runtime.mouse = createMouseState();
  runtime.hoverClick = null;
  runtime.pointer = null;
  setHover(null);
  drawPointer(null);
}

function setMode(mode) {
  disarmDesktop();
  clearMouse();
  runtime.controlState = createControlState();
  runtime.trackedBox = null;
  runtime.mode = mode;
  const mouse = mode === 'mouse';
  for (const id of ['#slide-viewport', '#deck-nav', '#slide-index', '#present-help']) $(id).hidden = mouse;
  for (const id of ['#mouse-workspace', '#mouse-help']) $(id).hidden = !mouse;
  $('#pointer-zone-control').hidden = !mouse;
  $('#vertical-control').hidden = !mouse;
  $('#reach-hint').hidden = !mouse;
  $('#click-mode-control').hidden = !mouse;
  elements.presentMode.setAttribute('aria-pressed', String(!mouse));
  elements.mouseMode.setAttribute('aria-pressed', String(mouse));
  elements.presentMode.classList.toggle('is-active', !mouse);
  elements.mouseMode.classList.toggle('is-active', mouse);
  elements.control.textContent = mouse ? '等待食指定位' : '中性';
  elements.recent.textContent = '—';
  syncDesktopButton();
}

const mousePhases = {idle: '等待手势', pointer: '指针移动', anchored: '已锁点，原地换竖拇指', needAim: '请先竖食指定位',
  clickPending: '保持拇指，确认单击', clicked: '已单击，等待重新定位',
  wheel: '滚轮模式 · 上下移手', conflict: '多手冲突，已暂停'};

function mouseFrame(selected, conflict, width, height, now) {
  const gesture = selected?.label ?? null;
  const center = selected ? handCenter(selected.box, width, height) : null;
  const {state, events} = stepMouse(runtime.mouse, {gesture, center, ambiguous: conflict}, now, runtime.zone, runtime.clickMode);
  runtime.mouse = state;
  elements.control.textContent = mousePhases[state.phase];
  const showPoint = ['pointer','anchored','clickPending','clicked','wheel'].includes(state.phase);
  const locked = runtime.clickMode === 'steady' && ['anchored','clickPending'].includes(state.phase);
  const hit = hitAt(state.pointer);
  const control = hit?.closest('button:not(:disabled), a[href], summary, input:not(:disabled), select:not(:disabled)');
  const target = elements.mouseWorkspace.contains(control) ? control : null;
  let progress = null;
  if (runtime.clickMode === 'hover') {
    const key = gesture === 'one' && !conflict ? (runtime.nativeArmed ? 'desktop' : target) : null;
    if (conflict || gesture === 'like' || gesture === 'dislike') runtime.hoverClick = null;
    const next = stepHover(runtime.hoverClick, {key, point: state.pointer, native: runtime.nativeArmed,
      missing: !gesture && !conflict}, now);
    runtime.hoverClick = next.state;
    if (key && next.state && !next.state.paused) {
      progress = next.state.progress;
      elements.control.textContent = next.state.fired ? '已单击，移向下一处' : '食指悬停中 · ' + Math.round(progress * 100) + '%';
    }
    if (next.click) events.push({type: 'click', ...state.pointer});
  }
  drawPointer(showPoint && !runtime.nativeArmed ? state.pointer : null, locked, progress);
  setHover(showPoint && !runtime.nativeArmed ? target : null);
  for (const event of events) {
    if (event.type === 'click') elements.recent.textContent = '左键单击';
    if (event.type === 'wheel') elements.recent.textContent = event.steps > 0 ? '向下滚动' : '向上滚动';
    if (runtime.nativeArmed) {
      const version = runtime.nativeVersion;
      runtime.nativeTask = window.gestureDesktopInput(event)
        .then(reply => {
          if (version === runtime.nativeVersion && !reply?.armed) onDesktopPaused();
        })
        .catch(() => { if (version === runtime.nativeVersion) onDesktopPaused(); });
    } else if (event.type === 'click' && elements.mouseWorkspace.contains(hit)) {
      const mouse = {view: window, bubbles: true, cancelable: true, button: 0,
        clientX: event.x * (innerWidth - 1), clientY: event.y * (innerHeight - 1)};
      if (hit.dispatchEvent(new MouseEvent('mousedown', {...mouse, buttons: 1})))
        target?.focus({preventScroll: true});
      hit.dispatchEvent(new MouseEvent('mouseup', mouse));
      hit.dispatchEvent(new MouseEvent('click', {...mouse, detail: 1}));
    } else if (event.type === 'wheel') {
      const deltaY = event.steps * 88;
      const reader = elements.reader;
      if (reader.dispatchEvent(new WheelEvent('wheel', {deltaY, bubbles: true, cancelable: true})))
        reader.scrollBy({top: deltaY, behavior: 'instant'});
    }
  }
  return {selected, conflict, state, events};
}
function recordFps(now) {
  if (!runtime.fps.started) runtime.fps.started = now;
  runtime.fps.count += 1;
  const elapsed = now - runtime.fps.started;
  if (elapsed >= 1000) {
    elements.fps.textContent = `${((runtime.fps.count * 1000) / elapsed).toFixed(1)} FPS`;
    runtime.fps = { count: 0, started: now };
  }
}
function processDetections(
  detections,
  sourceWidth,
  sourceHeight,
  now = performance.now()
) {
  const commands = detections.filter((item) => item.label !== 'other');
  const pageConflict =
    commands.some((item) => item.label === 'like') &&
    commands.some((item) => item.label === 'dislike');
  const conflict = runtime.mode === 'mouse' ? commands.length > 1 : pageConflict;
  let selected = conflict
    ? null
    : selectTrackedDetection(commands, runtime.trackedBox, iou);
  // At webcam frame rates a small moving hand or a change of hand shape can
  // leave the previous box between frames. Only continue a nearby single hand.
  if (!selected && runtime.mode === 'mouse' && commands.length === 1 && runtime.trackedBox &&
      now - runtime.lastTrackedAt <= controlConfig.missingGraceMs) {
    const old = handCenter(runtime.trackedBox, sourceWidth, sourceHeight);
    const next = handCenter(commands[0].box, sourceWidth, sourceHeight);
    if (Math.hypot(old.x - next.x, old.y - next.y) <= 0.09) selected = commands[0];
  }
  if (selected) {
    runtime.trackedBox = selected.box;
    runtime.lastTrackedAt = now;
  } else if (now - runtime.lastTrackedAt > controlConfig.missingGraceMs)
    runtime.trackedBox = null;
  elements.detection.textContent = conflict
    ? '多手冲突，已抑制'
    : selected
      ? `${selected.label} ${(selected.score * 100).toFixed(0)}%`
      : '未检测到手势';
  if (runtime.mode === 'mouse') return mouseFrame(selected, conflict, sourceWidth, sourceHeight, now);
  const transition = stepControl(
    runtime.controlState,
    { gesture: selected?.label, conflict },
    now,
    controlConfig
  );
  runtime.controlState = transition.state;
  transition.events.forEach((event) => {
    if (event.command === 'next') setPage(runtime.activePage + 1, 'like 手势');
    if (event.command === 'previous')
      setPage(runtime.activePage - 1, 'dislike 手势');
    if (event.command !== 'pointer')
      elements.recent.textContent = event.gesture;
  });
  elements.control.textContent = phaseLabel(runtime.controlState.phase);
  updatePointer(selected, sourceWidth, sourceHeight);
  return {
    selected,
    conflict,
    state: runtime.controlState,
    events: transition.events,
  };
}
async function processFrame(operation, frameTime) {
  if (
    document.hidden ||
    !runtime.detector ||
    elements.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
  )
    return;
  const width = elements.video.videoWidth;
  const height = elements.video.videoHeight;
  if (!width || !height) return;
  resizeCanvases(width, height);
  const context = elements.frame.getContext('2d', { willReadFrequently: true });
  context.drawImage(elements.video, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height);
  const detections = await inferSource(runtime.detector, data, width, height);
  if (operation !== runtime.operation) return;
  const result = processDetections(detections, width, height, frameTime);
  drawDetections(detections, width, height, result?.selected);
  if (runtime.nativeTask) {
    await runtime.nativeTask;
    runtime.nativeTask = null;
  }
  if (operation !== runtime.operation) return;
  recordFps(performance.now());
  elements.backend.textContent = `后端：${runtime.detector.backend}`;
}
function scheduleFrame() {
  if (!runtime.running) return;
  const operation = runtime.operation;
  const next = async (_time, metadata) => {
    if (!runtime.running || operation !== runtime.operation) return;
    const frameTime = metadata
      ? metadata.mediaTime * 1000
      : elements.video.currentTime * 1000;
    runtime.frameTask = processFrame(operation, frameTime);
    try {
      await runtime.frameTask;
    } catch (error) {
      if (operation !== runtime.operation) return;
      await stopCamera({ silent: true });
      setStatus(`推理已停止：${error.message}`, 'error');
      setControls(false, true);
    } finally {
      if (operation === runtime.operation) {
        runtime.frameTask = null;
        if (runtime.running) scheduleFrame();
      }
    }
  };
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype)
    elements.video.requestVideoFrameCallback(next);
  else window.setTimeout(next, 16);
}
async function startCamera() {
  const cleanup = stopCamera({ silent: true });
  const operation = runtime.operation;
  await cleanup;
  if (operation !== runtime.operation) return;
  setStatus('正在请求摄像头权限…');
  setControls(true);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user' },
      audio: false,
    });
    if (operation !== runtime.operation) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    runtime.stream = stream;
    elements.video.srcObject = stream;
    await elements.video.play();
    if (operation !== runtime.operation) return;
    elements.empty.classList.add('is-hidden');
    setStatus('正在加载本地模型…');
    const detector = new GestureInference();
    const backend = await detector.initialize();
    if (operation !== runtime.operation) {
      await detector.release();
      return;
    }
    runtime.detector = detector;
    elements.backend.textContent = `后端：${backend}`;
    runtime.fps = { count: 0, started: performance.now() };
    elements.fps.textContent = '测量中';
    runtime.running = true;
    syncDesktopButton();
    setStatus('摄像头与本地推理已运行', 'running');
    setControls(true);
    scheduleFrame();
  } catch (error) {
    if (operation !== runtime.operation) return;
    runtime.running = false;
    await stopCamera({ silent: true });
    const cameraMessages = {
      NotAllowedError: '请在 Chrome 地址栏的网站设置中允许摄像头，然后重试',
      NotFoundError: '未找到摄像头，请连接设备后重试',
      NotReadableError: '摄像头暂时无法读取，请关闭占用它的程序后重试',
    };
    setStatus(cameraMessages[error.name] || `无法开始：${error.message}`, 'error');
    elements.backend.textContent = '后端：未就绪';
    elements.detection.textContent = '模型未运行';
    setControls(false, true);
  }
}
async function stopCamera({ silent = false } = {}) {
  runtime.operation += 1;
  runtime.running = false;
  disarmDesktop();
  clearMouse();
  runtime.stream?.getTracks().forEach((track) => track.stop());
  runtime.stream = null;
  elements.video.srcObject = null;
  const detector = runtime.detector;
  const frameTask = runtime.frameTask;
  runtime.detector = null;
  runtime.frameTask = null;
  elements.overlay
    .getContext('2d')
    .clearRect(0, 0, elements.overlay.width, elements.overlay.height);
  elements.empty.classList.remove('is-hidden');
  elements.cursor.classList.remove('visible');
  runtime.controlState = createControlState();
  runtime.trackedBox = null;
  elements.control.textContent = '中性';
  elements.detection.textContent = '—';
  elements.backend.textContent = '后端：未初始化';
  elements.fps.textContent = '—';
  if (!silent) setStatus('已停止并释放摄像头');
  setControls(false);
  // A captured frame can still be running on the GPU after the tracks stop.
  if (frameTask) await frameTask.catch(() => {});
  await detector?.release();
}
function renderBaseline(epochs) {
  const chart = $('#training-chart');
  const note = $('#curve-note');
  const valid = epochs.filter(
    (item) =>
      Number.isFinite(item.epoch) &&
      Number.isFinite(item.map50) &&
      Number.isFinite(item.map5095)
  );
  if (!valid.length) return;
  const width = 620;
  const height = 170;
  const pad = 30;
  const minEpoch = Math.min(...valid.map((item) => item.epoch));
  const maxEpoch = Math.max(...valid.map((item) => item.epoch));
  const points = (key) =>
    valid
      .map((item) => {
        const x =
          pad +
          ((width - pad * 2) * (item.epoch - minEpoch)) /
            Math.max(1, maxEpoch - minEpoch);
        const y =
          height -
          pad -
          (height - pad * 2) * Math.max(0, Math.min(1, item[key]));
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  chart.replaceChildren();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const grid = [0, 0.5, 1].map(value => {
    const y = height - pad - value * (height - 2 * pad);
    return `<line x1="${pad}" y1="${y}" x2="${width-pad}" y2="${y}" stroke="#d2d3d1"/>
      <text x="${pad-5}" y="${y+4}" text-anchor="end">${value}</text>`;
  }).join('');
  svg.setAttribute('font-size', '12');
  svg.setAttribute('aria-label', '各轮验证集 mAP50 与 mAP50–95');
  svg.innerHTML = `${grid}
    <polyline points="${points('map50')}" fill="none" stroke="#a06a16" stroke-width="3"/>
    <polyline points="${points('map5095')}" fill="none" stroke="#172033" stroke-width="3"/>
    <text x="${pad}" y="16" fill="#a06a16">mAP50</text>
    <text x="${pad + 70}" y="16" fill="#172033">mAP50–95</text>
    <text x="${pad}" y="${height-8}">${minEpoch}</text>
    <text x="${width/2}" y="${height-8}" text-anchor="middle">训练轮数</text>
    <text x="${width-pad}" y="${height-8}" text-anchor="end">${maxEpoch}</text>`;
  chart.append(svg);
  const best = valid.reduce((prev, row) => row.map5095 > prev.map5095 ? row : prev);
  note.textContent = `第 ${best.epoch} 轮的验证集 mAP50–95 最高，为 ${best.map5095.toFixed(3)}。同轮 mAP50 为 ${best.map50.toFixed(3)}。`;
}
async function loadBaseline() {
  try {
    const response = await fetch('./model/baseline.json', {
      cache: 'no-store',
    });
    if (!response.ok) return;
    const data = await response.json();
    if (data.split === 'val' && Array.isArray(data.epochs)) renderBaseline(data.epochs);
  } catch {
    /* baseline.json is optional */
  }
}
elements.start.addEventListener('click', startCamera);
elements.presentMode.addEventListener('click', () => setMode('present'));
elements.mouseMode.addEventListener('click', () => setMode('mouse'));
function applyZone() {
  runtime.zone = pointerZone($('#pointer-zone').value, $('#vertical-reach').value);
  clearMouse();
  if (runtime.nativeArmed) onDesktopPaused();
}
$('#pointer-zone').addEventListener('change', applyZone);
$('#vertical-reach').addEventListener('change', () => {
  const url = new URL(location.href);
  url.searchParams.set('reach', $('#vertical-reach').value);
  history.replaceState(null, '', url);
  applyZone();
});
function updateAimHelp() {
  $('#click-mode').value = runtime.clickMode;
  $('#aim-help').textContent = {hover: runtime.nativeArmed ? '停在一处 0.8 秒即单击' : '指向按钮 0.8 秒即单击',
    steady: '停稳至双环，再换拇指', classic: '定位'}[runtime.clickMode];
  $('#thumb-help').hidden = runtime.clickMode === 'hover';
  $('#reach-hint').textContent = runtime.clickMode === 'hover'
    ? '绿点是手框中心。绿点到虚线上沿或下沿时，光标到达页面顶端或底端。'
    : '绿点是手框中心，虚线框标出指针活动区。';
}
$('#click-mode').addEventListener('change', (event) => {
  runtime.clickMode = event.target.value;
  elements.control.textContent = '等待食指定位';
  const url = new URL(location.href);
  url.searchParams.set('mode', 'mouse');
  url.searchParams.set('aim', runtime.clickMode);
  if (!url.searchParams.has('reach')) $('#vertical-reach').value = defaultReach(runtime.clickMode);
  applyZone();
  history.replaceState(null, '', url);
  updateAimHelp();
});
for (const button of document.querySelectorAll('[data-mouse-topic]')) {
  button.addEventListener('click', () => {
    for (const tab of document.querySelectorAll('[data-mouse-topic]')) {
      tab.classList.toggle('is-active', button === tab);
      tab.setAttribute('aria-pressed', String(button === tab));
    }
    for (const panel of document.querySelectorAll('[data-topic-panel]')) {
      panel.hidden = panel.dataset.topicPanel !== button.dataset.mouseTopic;
      panel.classList.toggle('is-active', !panel.hidden);
    }
    elements.reader.scrollTop = 0;
    $('#mouse-feedback').textContent = `已打开${button.textContent.trim()}`;
  });
}
function onDesktopPaused() {
  disarmDesktop();
  clearMouse();
  elements.control.textContent = '系统鼠标已暂停';
}
window.addEventListener('gesture-desktop-paused', onDesktopPaused);
elements.desktop.addEventListener('click', async (event) => {
  if (!event.isTrusted || runtime.mode !== 'mouse' || !runtime.running) return;
  if (runtime.nativeArmed) return onDesktopPaused();
  clearMouse();
  const version = ++runtime.nativeVersion;
  elements.desktop.disabled = true;
  try {
    const reply = await window.gestureDesktopInput({type: 'arm'});
    if (version !== runtime.nativeVersion) return;
    runtime.nativeArmed = Boolean(reply?.armed);
    elements.control.textContent = runtime.nativeArmed ? '系统鼠标已启用 · Esc 暂停' : '系统鼠标已暂停';
  } catch {
    if (version === runtime.nativeVersion) elements.control.textContent = '系统鼠标连接失败';
  } finally {
    syncDesktopButton();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (runtime.nativeArmed) onDesktopPaused();
    clearMouse();
    runtime.controlState = createControlState();
    runtime.trackedBox = null;
  }
});
elements.retry.addEventListener('click', startCamera);
elements.stop.addEventListener('click', stopCamera);
elements.recordingFolder.addEventListener('click', async (event) => {
  if (!event.isTrusted || runtime.recorder?.isRecording) return;
  await runtime.recorder.chooseDirectory();
});
elements.recordingStart.addEventListener('click', async (event) => {
  if (!event.isTrusted || !runtime.running || runtime.recorder?.isRecording) return;
  await runtime.recorder.start();
});
elements.recordingStop.addEventListener('click', (event) => {
  if (!event.isTrusted) return;
  runtime.recorder?.stop();
});
elements.previous.addEventListener('click', () =>
  setPage(runtime.activePage - 1)
);
elements.next.addEventListener('click', () => setPage(runtime.activePage + 1));
$('#slide-viewport').addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') setPage(runtime.activePage - 1);
  if (event.key === 'ArrowRight') setPage(runtime.activePage + 1);
});
window.addEventListener('beforeunload', () =>
  runtime.stream?.getTracks().forEach((track) => track.stop())
);
loadBaseline();
setupRecorder();
$('#vertical-reach').value = initialReach;
updateAimHelp();
setMode(new URLSearchParams(location.search).get('mode') === 'mouse' ? 'mouse' : 'present');
window.GestureDemo = Object.freeze({
  GestureInference,
  inferSource,
  startCamera,
  stopCamera,
  setPage,
  processDetections,
  getState: () => ({
    ...runtime,
    stream: Boolean(runtime.stream),
    detector: Boolean(runtime.detector),
  }),
});
