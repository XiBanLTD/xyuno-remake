import {AsyncLocalStorage} from 'node:async_hooks';

// The operation is available after the normal authentication step has resolved.
export const archiveOperation = new AsyncLocalStorage<() => string | undefined>();
