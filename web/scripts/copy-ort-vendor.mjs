import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const target = join(root, 'vendor');
const runtimeFiles = [
  'ort.webgpu.min.mjs',
  'ort.wasm.min.mjs',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
];
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const file of runtimeFiles)
  await cp(join(source, file), join(target, file));
for (const file of ['ONNX-Runtime.txt', 'ONNX-ThirdPartyNotices.txt'])
  await cp(join(root, '..', 'licenses', file), join(target, file));
await writeFile(
  join(target, 'NOTICE.md'),
  'ONNX Runtime Web v1.23.2\nCopyright (c) Microsoft Corporation.\nLicense: MIT.\nSource: https://github.com/microsoft/onnxruntime\n'
);
console.log('已复制 ONNX Runtime Web 浏览器运行文件到 vendor/');
