// Screen-capture helper for a human-operated demo.  It deliberately never
// requests capture until start() is called from the recording button.
export const MIN_RECORDING_SECONDS = 10;
export const MAX_RECORDING_SECONDS = 120;

export function recordingFileName(date = new Date()) {
  const part = (value) => String(value).padStart(2, '0');
  return `gesture-demo-${date.getFullYear()}${part(date.getMonth() + 1)}${part(date.getDate())}-${part(date.getHours())}${part(date.getMinutes())}${part(date.getSeconds())}.webm`;
}

export function supportedMimeType(MediaRecorderCtor) {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((value) => MediaRecorderCtor.isTypeSupported?.(value)) || '';
}

function defaultDownload(blob, name) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Records a display stream to a chosen Chrome directory when available, or
 * falls back to an ordinary browser download.  This class has no camera or
 * screen side effect until start() is called.
 */
export class ScreenDemoRecorder {
  constructor({
    mediaDevices = navigator.mediaDevices,
    MediaRecorderCtor = window.MediaRecorder,
    now = () => performance.now(),
    setIntervalFn = window.setInterval.bind(window),
    clearIntervalFn = window.clearInterval.bind(window),
    setTimeoutFn = window.setTimeout.bind(window),
    clearTimeoutFn = window.clearTimeout.bind(window),
    download = defaultDownload,
    onState = () => {},
  } = {}) {
    this.mediaDevices = mediaDevices;
    this.MediaRecorderCtor = MediaRecorderCtor;
    this.now = now;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.download = download;
    this.onState = onState;
    this.phase = 'idle';
    this.directory = null;
    this.stream = null;
    this.recorder = null;
    this.writer = null;
    this.chunks = [];
    this.writeQueue = Promise.resolve();
    this.startedAt = 0;
    this.tick = null;
    this.limitTimer = null;
    this.name = null;
    this.stopReason = '';
  }

  get isRecording() {
    return this.phase === 'recording' || this.phase === 'stopping';
  }

  emit(extra = {}) {
    const elapsed = this.startedAt ? Math.max(0, (this.now() - this.startedAt) / 1000) : 0;
    this.onState({
      phase: this.phase,
      seconds: Math.min(MAX_RECORDING_SECONDS, elapsed),
      directoryName: this.directory?.name || null,
      ...extra,
    });
  }

  async chooseDirectory(selectDirectory = window.showDirectoryPicker?.bind(window)) {
    if (!selectDirectory) {
      this.emit({ message: '当前浏览器不支持项目目录直存；停止后会下载 WebM 文件。' });
      return null;
    }
    this.phase = 'choosing-directory';
    this.emit({ message: '请选择项目中的 demo-recordings 文件夹。' });
    try {
      this.directory = await selectDirectory({ mode: 'readwrite' });
      this.phase = 'idle';
      this.emit({ message: `将直接保存到：${this.directory.name}` });
      return this.directory;
    } catch (error) {
      this.phase = 'idle';
      this.emit({ message: error?.name === 'AbortError' ? '未选择目录；仍可录制并下载文件。' : `目录选择失败：${error.message}` });
      return null;
    }
  }

  async start() {
    if (this.isRecording || this.phase === 'preparing') return false;
    if (!this.mediaDevices?.getDisplayMedia || !this.MediaRecorderCtor)
      throw new Error('此浏览器不支持屏幕录制（需要 Chrome 的 MediaRecorder）。');
    this.phase = 'preparing';
    this.emit({ message: '请选择“Chrome 标签页”中的手势控制台，然后点分享。' });
    this.name = recordingFileName();
    // getDisplayMedia must be invoked while the button's transient user
    // activation is still live.  Do it before awaiting any filesystem work.
    let displayPromise;
    try {
      displayPromise = this.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (this.directory) {
        const handle = await this.directory.getFileHandle(this.name, { create: true });
        this.writer = await handle.createWritable();
      }
      // Chrome displays its own picker here; there is intentionally no automatic
      // selection of a source and no call before the user presses Start.
      this.stream = await displayPromise;
      const mimeType = supportedMimeType(this.MediaRecorderCtor);
      this.recorder = mimeType
        ? new this.MediaRecorderCtor(this.stream, { mimeType })
        : new this.MediaRecorderCtor(this.stream);
      this.chunks = [];
      this.writeQueue = Promise.resolve();
      this.recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        if (this.writer) this.writeQueue = this.writeQueue.then(() => this.writer.write(event.data));
        else this.chunks.push(event.data);
      };
      this.recorder.onerror = () => this.finish(new Error('浏览器录制器发生错误。'));
      this.recorder.onstop = () => this.finish();
      for (const track of this.stream.getVideoTracks()) {
        track.addEventListener('ended', () => this.stop('已停止共享'));
      }
      this.startedAt = this.now();
      this.phase = 'recording';
      this.recorder.start(1000);
      this.tick = this.setIntervalFn(() => this.emit({ message: '录制中' }), 250);
      this.limitTimer = this.setTimeoutFn(() => this.stop('已达到 120 秒上限'), MAX_RECORDING_SECONDS * 1000);
      this.emit({ message: '录制中：至少录满 10 秒；停止共享也会保存。' });
      return true;
    } catch (error) {
      await this.abortWriter();
      this.stream?.getTracks().forEach((track) => track.stop());
      displayPromise?.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => {});
      this.stream = null;
      this.phase = 'error';
      this.emit({ message: error?.name === 'NotAllowedError' ? '未开始录制：请在 Chrome 共享对话框中选择并确认。' : `无法开始录制：${error.message}` });
      return false;
    }
  }

  stop(reason = '用户停止') {
    if (this.phase !== 'recording') return false;
    const seconds = (this.now() - this.startedAt) / 1000;
    if (seconds < MIN_RECORDING_SECONDS && reason === '用户停止') {
      this.emit({ message: `请至少再录 ${(MIN_RECORDING_SECONDS - seconds).toFixed(1)} 秒，以满足 10 秒下限。` });
      return false;
    }
    this.phase = 'stopping';
    this.stopReason = reason;
    this.emit({ message: '正在写入视频文件…' });
    this.clearTimers();
    if (this.recorder?.state !== 'inactive') this.recorder.stop();
    this.stream?.getTracks().forEach((track) => track.stop());
    return true;
  }

  clearTimers() {
    if (this.tick) this.clearIntervalFn(this.tick);
    if (this.limitTimer) this.clearTimeoutFn(this.limitTimer);
    this.tick = null;
    this.limitTimer = null;
  }

  async abortWriter() {
    if (!this.writer) return;
    try { await this.writer.abort?.(); } catch { /* best effort */ }
    this.writer = null;
  }

  async finish(error = null) {
    if (!this.isRecording && this.phase !== 'stopping') return;
    this.clearTimers();
    const seconds = Math.min(MAX_RECORDING_SECONDS, Math.max(0, (this.now() - this.startedAt) / 1000));
    try {
      await this.writeQueue;
      if (error) throw error;
      if (this.writer) await this.writer.close();
      else this.download(new Blob(this.chunks, { type: this.recorder?.mimeType || 'video/webm' }), this.name);
      this.phase = 'complete';
      const destination = this.directory ? `已保存到 ${this.directory.name}/${this.name}` : `已下载 ${this.name}`;
      this.emit({
        message: `${destination}（${seconds.toFixed(1)} 秒；${seconds >= MIN_RECORDING_SECONDS ? '时长合格' : '少于 10 秒，请重录'}）。`,
        result: { name: this.name, seconds, destination: this.directory ? 'directory' : 'download', validDuration: seconds >= MIN_RECORDING_SECONDS && seconds <= MAX_RECORDING_SECONDS },
      });
    } catch (finishError) {
      await this.abortWriter();
      this.phase = 'error';
      this.emit({ message: `保存失败：${finishError.message}` });
    } finally {
      this.stream?.getTracks().forEach((track) => track.stop());
      this.stream = null;
      this.recorder = null;
      this.writer = null;
      this.chunks = [];
    }
  }
}
