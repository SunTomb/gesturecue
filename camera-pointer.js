import {inferSource, iou} from './inference.js';

// A close hand may be boxed around the folded fingers only. Give the same detector
// a second view at a smaller apparent size; all returned boxes use camera pixels.
const SCALE = 0.44;
const largeHand = (box, w, h) => box.height / h >= 0.25 || box.width / w >= 0.22;
const clamp = (v, max) => Math.min(max, Math.max(0, v));

export function confirmedIndex(detections, originalBox, w, h) {
  const commands = detections.filter(d => d.label !== 'other');
  if (commands.length !== 1) return null;
  const finger = commands[0];
  if (finger.label !== 'one' || finger.score < 0.80 || !largeHand(finger.box, w, h)) return null;
  if (originalBox && iou(finger.box, originalBox) < 0.32) return null;
  if (detections.some(d => d !== finger && (d.score >= finger.score || iou(d.box, finger.box) < 0.32))) return null;
  return {...finger, closeUp: true};
}

export class CameraPointer {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d', {willReadFrequently: true});
    this.reset();
  }
  reset() {
    this.lastBox = null;
    this.recheckAt = 0;
    this.nextAttempt = 0;
  }
  async smallerView(detector, frame) {
    const {width, height} = frame;
    const ratio = 500 / Math.max(width, height);
    const w = Math.round(width * ratio), h = Math.round(height * ratio);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    const dx = w * (1 - SCALE) / 2, dy = h * (1 - SCALE) / 2;
    this.context.fillStyle = '#727272';
    this.context.fillRect(0, 0, w, h);
    this.context.drawImage(frame, dx, dy, w * SCALE, h * SCALE);
    const hits = await inferSource(detector, this.context.getImageData(0, 0, w, h), w, h);
    const x = value => clamp((value - dx) / (w * SCALE) * width, width);
    const y = value => clamp((value - dy) / (h * SCALE) * height, height);
    return hits.map(hit => {
      const b = hit.box;
      return {...hit, box: {x: x(b.x), y: y(b.y),
        width: x(b.x + b.width) - x(b.x), height: y(b.y + b.height) - y(b.y)}};
    });
  }
  async detect(detector, frame, now) {
    const {width, height} = frame;
    let small = null;
    if (this.lastBox && now < this.recheckAt) {
      small = await this.smallerView(detector, frame);
      const match = confirmedIndex(small, this.lastBox, width, height);
      if (match) {
        this.lastBox = match.box;
        return [match];
      }
    }
    this.lastBox = null;
    const context = frame.getContext('2d', {willReadFrequently: true});
    const primary = await inferSource(detector, context.getImageData(0, 0, width, height), width, height);
    if (primary.length > 1 || (primary.length === 1 &&
        (primary[0].label !== 'other' || !largeHand(primary[0].box, width, height)))) return primary;
    if (now < this.nextAttempt) return primary;
    if (!small) small = await this.smallerView(detector, frame);
    const finger = confirmedIndex(small, primary[0]?.box, width, height);
    if (!finger) { this.nextAttempt = now + 250; return primary; }
    this.lastBox = finger.box;
    this.recheckAt = now + 900;
    return [finger];
  }
}
