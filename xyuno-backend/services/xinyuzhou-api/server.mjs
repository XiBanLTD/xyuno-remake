// Retain the executable entry point while production runs compiled TypeScript.
import { pathToFileURL } from 'node:url';
import { main } from './dist/src/runtime/server.js';
export { createXinyuzhouServer } from './dist/src/runtime/server.js';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
