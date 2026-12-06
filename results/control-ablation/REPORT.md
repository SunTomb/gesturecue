# Control ablation C/D — controlled fixture replay

This is a deterministic **fixture/replay**, not a real participant or webcam result. Three fixed HaGRID validation JPEGs plus a blank 480×360 canvas were inferred through the deployed browser ONNX path (WebGPU), then the same timestamped detections were replayed through each controller.

- Trace: 12 FPS, 248 frames (20.67 s); 4 annotated intended commands; threshold 0.55.
- Deployed controller source: `web/control.js` SHA-256 `e444a0ccf5c3d5ba66ca15e8936a0dd7198db0039f3c8bc7c4cfcd1095c2f3cb`; deployment config: stable 400 ms, release 250 ms, missing grace 180 ms.
- The fixture explicitly includes neutral/release segments, a 4 s long hold, a 333 ms controlled blank gap while locked, and a 250 ms deliberate non-intent like exposure. These perturbations are annotations, not participant behavior.

## C. Control-policy ablation

| name | exact_once_successes | intents | exact_once_rate | repeats | wrong_direction | missed | false_events | false_per_minute | latency_ms_p50 | latency_ms_p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1_each_frame | 0 | 4 | 0 | 117 | 0 | 0 | 3 | 17.561 | 0 | 0 |
| C2_stable_400_interval_400 | 1 | 4 | 0.25 | 17 | 0 | 0 | 0 | 0 | 416.666 | 416.667 |
| C3_release_latch_no_grace | 3 | 4 | 0.75 | 1 | 0 | 0 | 0 | 0 | 416.666 | 416.667 |
| C4_release_latch_deployed | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 416.666 | 416.667 |

## D. Stability/release scan (actual deployed state machine with only config varied)

| name | exact_once_successes | intents | exact_once_rate | repeats | wrong_direction | missed | false_events | false_per_minute | latency_ms_p50 | latency_ms_p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D_stable_100_release_200 | 4 | 4 | 1 | 0 | 0 | 0 | 1 | 5.854 | 166.666 | 166.667 |
| D_stable_100_release_250 | 4 | 4 | 1 | 0 | 0 | 0 | 1 | 5.854 | 166.666 | 166.667 |
| D_stable_100_release_300 | 4 | 4 | 1 | 0 | 0 | 0 | 1 | 5.854 | 166.666 | 166.667 |
| D_stable_200_release_200 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 250 | 250 |
| D_stable_200_release_250 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 250 | 250 |
| D_stable_200_release_300 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 250 | 250 |
| D_stable_300_release_200 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 333.333 | 333.333 |
| D_stable_300_release_250 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 333.333 | 333.333 |
| D_stable_300_release_300 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 333.333 | 333.333 |
| D_stable_400_release_200 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 416.666 | 416.667 |
| D_stable_400_release_250 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 416.666 | 416.667 |
| D_stable_400_release_300 | 4 | 4 | 1 | 0 | 0 | 0 | 0 | 0 | 416.666 | 416.667 |

Metric definitions: exact-once success requires exactly one correct and zero opposite events in an annotated intent window; repeats are additional correct events; wrong direction is an opposite event; missed is no matching event. False events are all events outside intent windows, normalized by all non-intent fixture time. Latency is from annotated intent onset to first matching command, reported on non-missed intents.

Raw per-frame deployed ONNX detections and annotations: [detection_timeline.json](detection_timeline.json). Full per-policy event accounting: [control_ablation.json](control_ablation.json).
