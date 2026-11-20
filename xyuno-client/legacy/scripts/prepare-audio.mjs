import { copyFile, mkdir } from 'node:fs/promises';

const output = new URL('../public/vendor/', import.meta.url);
await mkdir(output, { recursive: true });
for (const name of ['recorder.min.js', 'encoderWorker.min.js', 'decoderWorker.min.js', 'decoderWorker.min.wasm']) {
  await copyFile(new URL('../node_modules/opus-recorder/dist/' + name, import.meta.url), new URL(name, output));
}
await copyFile(new URL('../node_modules/opus-recorder/LICENSE.md', import.meta.url), new URL('LICENSE.md', output));
