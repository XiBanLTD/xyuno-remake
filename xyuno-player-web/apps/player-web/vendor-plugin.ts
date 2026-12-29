import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'vite';

// opus-recorder ships worker scripts that audio.ts loads from <mount>/vendor/.
const files = ['recorder.min.js', 'encoderWorker.min.js', 'decoderWorker.min.js', 'decoderWorker.min.wasm', 'waveWorker.min.js'];

function vendorDirectory() {
  const entry = createRequire(import.meta.url).resolve('opus-recorder/package.json');
  return path.join(path.dirname(entry), 'dist');
}

export function vendorAssets(): Plugin {
  const directory = vendorDirectory();
  return {
    name: 'opus-recorder-vendor',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url || '').split('?')[0];
        const name = path.posix.basename(pathname);
        if (!pathname.endsWith(`/vendor/${name}`) || !files.includes(name)) return next();
        readFile(path.join(directory, name)).then(
          body => {
            response.setHeader('content-type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8');
            response.end(body);
          },
          next,
        );
      });
    },
    async generateBundle() {
      for (const name of files)
        this.emitFile({ type: 'asset', fileName: `vendor/${name}`, source: await readFile(path.join(directory, name)) });
    },
  };
}
