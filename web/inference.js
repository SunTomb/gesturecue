export const INPUT_SIZE = 416;
export const LABELS = Object.freeze(['like', 'dislike', 'one', 'other']);

export function letterboxDimensions(width, height, size = INPUT_SIZE) {
  const scale = Math.min(size / width, size / height);
  const resizedWidth = Math.round(width * scale);
  const resizedHeight = Math.round(height * scale);
  return {
    scale,
    resizedWidth,
    resizedHeight,
    padX: Math.floor((size - resizedWidth) / 2),
    padY: Math.floor((size - resizedHeight) / 2),
    size,
  };
}

/**
 * Browser-independent bilinear letterbox. Sampling follows OpenCV's half-pixel
 * mapping closely, so camera frames and fixed-image checks share preprocessing.
 */
export function letterboxRgba(
  rgba,
  sourceWidth,
  sourceHeight,
  size = INPUT_SIZE,
  fill = 114
) {
  const transform = letterboxDimensions(sourceWidth, sourceHeight, size);
  const output = new Uint8ClampedArray(size * size * 4);

  for (let pixel = 0; pixel < size * size; pixel += 1) {
    const index = pixel * 4;
    output[index] = fill;
    output[index + 1] = fill;
    output[index + 2] = fill;
    output[index + 3] = 255;
  }

  const xRatio = sourceWidth / transform.resizedWidth;
  const yRatio = sourceHeight / transform.resizedHeight;
  for (let y = 0; y < transform.resizedHeight; y += 1) {
    const sourceY = Math.max(0, (y + 0.5) * yRatio - 0.5);
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(sourceHeight - 1, y0 + 1);
    const fy = sourceY - y0;
    for (let x = 0; x < transform.resizedWidth; x += 1) {
      const sourceX = Math.max(0, (x + 0.5) * xRatio - 0.5);
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(sourceWidth - 1, x0 + 1);
      const fx = sourceX - x0;
      const destination =
        ((y + transform.padY) * size + x + transform.padX) * 4;
      const topLeft = (y0 * sourceWidth + x0) * 4;
      const topRight = (y0 * sourceWidth + x1) * 4;
      const bottomLeft = (y1 * sourceWidth + x0) * 4;
      const bottomRight = (y1 * sourceWidth + x1) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const top =
          rgba[topLeft + channel] * (1 - fx) + rgba[topRight + channel] * fx;
        const bottom =
          rgba[bottomLeft + channel] * (1 - fx) +
          rgba[bottomRight + channel] * fx;
        output[destination + channel] = Math.round(
          top * (1 - fy) + bottom * fy
        );
      }
    }
  }
  return output;
}

export function rgbToNchw(rgba, width, height) {
  const plane = width * height;
  const output = new Float32Array(plane * 3);
  for (let pixel = 0; pixel < plane; pixel += 1) {
    const source = pixel * 4;
    output[pixel] = rgba[source] / 255;
    output[plane + pixel] = rgba[source + 1] / 255;
    output[plane * 2 + pixel] = rgba[source + 2] / 255;
  }
  return output;
}

export function iou(a, b) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = a.width * a.height + b.width * b.height - intersection;
  return intersection / Math.max(1e-9, union);
}

export function nms(detections, threshold = 0.45) {
  const chosen = [];
  for (const item of [...detections].sort((a, b) => b.score - a.score)) {
    const duplicate = chosen.some(
      (kept) =>
        kept.classId === item.classId && iou(kept.box, item.box) > threshold
    );
    if (!duplicate) chosen.push(item);
  }
  return chosen;
}

export function mapBoxToSource(box, transform, sourceWidth, sourceHeight) {
  const sourceX = (box.x - transform.padX) / transform.scale;
  const sourceY = (box.y - transform.padY) / transform.scale;
  const sourceWidthValue = box.width / transform.scale;
  const sourceHeightValue = box.height / transform.scale;
  const clamp = (value, max) => Math.max(0, Math.min(max, value));
  const x = clamp(sourceX, sourceWidth);
  const y = clamp(sourceY, sourceHeight);
  return {
    x,
    y,
    width: Math.max(0, clamp(sourceX + sourceWidthValue, sourceWidth) - x),
    height: Math.max(0, clamp(sourceY + sourceHeightValue, sourceHeight) - y),
  };
}

/** Decode [1, 8, anchors] = cx,cy,w,h + like,dislike,one,other. Coordinates are input pixels. */
export function decodeYoloOutput(
  data,
  dims,
  transform,
  sourceWidth,
  sourceHeight,
  confidence = 0.55
) {
  const channels = dims.at(-2);
  const anchors = dims.at(-1);
  if (channels !== 8 || !anchors)
    throw new Error(`模型输出维度异常：期望 [1,8,N]，实际为 [${dims.join(',')}]`);
  const detections = [];
  for (let index = 0; index < anchors; index += 1) {
    let classId = 0;
    let score = data[4 * anchors + index];
    for (let candidateClass = 1; candidateClass < 4; candidateClass += 1) {
      const candidateScore = data[(4 + candidateClass) * anchors + index];
      if (candidateScore > score) {
        classId = candidateClass;
        score = candidateScore;
      }
    }
    if (score < confidence) continue;
    const cx = data[index];
    const cy = data[anchors + index];
    const width = data[2 * anchors + index];
    const height = data[3 * anchors + index];
    const box = mapBoxToSource(
      { x: cx - width / 2, y: cy - height / 2, width, height },
      transform,
      sourceWidth,
      sourceHeight
    );
    if (box.width > 1 && box.height > 1)
      detections.push({ classId, label: LABELS[classId], score, box });
  }
  return nms(detections);
}

export class GestureInference {
  constructor({
    modelUrl = './model/gesture.onnx',
    wasmPath = './vendor/',
  } = {}) {
    this.modelUrl = modelUrl;
    this.wasmPath = wasmPath;
    this.session = null;
    this.backend = null;
    this.ort = null;
  }

  async initialize() {
    try {
      await this.loadRuntime('webgpu');
      await this.createSession('webgpu');
    } catch (webGpuError) {
      await this.loadRuntime('wasm');
      await this.createSession('wasm');
    }
    return this.backend;
  }

  async loadRuntime(kind) {
    this.ort = await import(
      kind === 'webgpu'
        ? './vendor/ort.webgpu.min.mjs'
        : './vendor/ort.wasm.min.mjs'
    );
    this.ort.env.wasm.wasmPaths = new URL(this.wasmPath, document.baseURI).href;
  }

  async createSession(provider) {
    if (provider === 'wasm') {
      this.ort.env.wasm.numThreads = 1;
      this.ort.env.wasm.proxy = false;
    }
    await this.session?.release?.();
    this.session = await this.ort.InferenceSession.create(this.modelUrl, {
      executionProviders: [provider],
    });
    this.backend = provider === 'webgpu' ? 'WebGPU' : 'WASM（单线程）';
  }

  async infer(rgba, sourceWidth, sourceHeight, confidence = 0.55) {
    if (!this.session) throw new Error('推理会话尚未初始化');
    const transform = letterboxDimensions(sourceWidth, sourceHeight);
    const prepared = letterboxRgba(rgba, sourceWidth, sourceHeight);
    const createFeeds = () => {
      const input = new this.ort.Tensor(
        'float32',
        rgbToNchw(prepared, INPUT_SIZE, INPUT_SIZE),
        [1, 3, INPUT_SIZE, INPUT_SIZE]
      );
      return { [this.session.inputNames[0]]: input };
    };
    let output;
    try {
      output = (await this.session.run(createFeeds()))[
        this.session.outputNames[0]
      ];
    } catch (webGpuRunError) {
      if (this.backend !== 'WebGPU') throw webGpuRunError;
      await this.loadRuntime('wasm');
      await this.createSession('wasm');
      output = (await this.session.run(createFeeds()))[
        this.session.outputNames[0]
      ];
    }
    return decodeYoloOutput(
      output.data,
      output.dims,
      transform,
      sourceWidth,
      sourceHeight,
      confidence
    );
  }

  async release() {
    await this.session?.release?.();
    this.session = null;
    this.backend = null;
  }
}

/** Convenience API for tests: accepts ImageData or its .data buffer. */
export function inferSource(
  detector,
  imageDataOrRgba,
  width,
  height,
  confidence = 0.55
) {
  const rgba = imageDataOrRgba.data ?? imageDataOrRgba;
  return detector.infer(rgba, width, height, confidence);
}
