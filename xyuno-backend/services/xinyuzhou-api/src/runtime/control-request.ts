import { controlFetch as request, CONTROL_TIMEOUT_MS } from '../infrastructure/http/control-request.js';
import { inferenceAsync } from '../api/inference/errors.js';
export { CONTROL_TIMEOUT_MS };
export const controlFetch = (...args: Parameters<typeof request>) => inferenceAsync(() => request(...args));
