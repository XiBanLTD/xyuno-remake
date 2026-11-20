import { parentPort } from 'node:worker_threads';
import { pillowThumbnail } from './pillow-thumbnail.js';
parentPort!.once('message', (input: { bytes: Uint8Array; width: number; height: number }) => {
    try { parentPort!.postMessage({ result: pillowThumbnail(input.bytes, input.width, input.height) }); }
    catch { parentPort!.postMessage({ error: true }); }
    finally { parentPort!.close(); }
});
