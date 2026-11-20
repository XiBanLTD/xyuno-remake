import { setTimeout as pause } from 'node:timers/promises';
import { BusinessError } from '../../business/rules.js';
export const CONTROL_TIMEOUT_MS = 10000;
// Only control reads and explicitly idempotent reservations use this helper.
// Inference submission must keep its existing unknown-result recovery path.
export async function controlFetch(url: string, options: RequestInit, code: string, message: string) {
    const signal = AbortSignal.any([
        options.signal || new AbortController().signal,
        AbortSignal.timeout(CONTROL_TIMEOUT_MS),
    ]);
    for (let attempt = 0; attempt < 5; attempt++) {
        options.signal?.throwIfAborted();
        try {
            const response = await fetch(url, { ...options, signal });
            if (![429, 502, 503, 504].includes(response.status))
                return response;
            // 429 also carries definitive user/dealer quota decisions. Only the
            // gateway queue's temporary busy response is a transport retry here.
            if (response.status === 429) {
                const reason = await response.clone().json().catch(() => null);
                if (reason?.error?.code !== 'upstream_busy')
                    return response;
            }
            await response.body?.cancel();
        }
        catch {
            options.signal?.throwIfAborted();
        }
        if (signal.aborted || attempt === 4)
            break;
        try {
            await pause(150 * 2 ** attempt + Math.floor(Math.random() * 150), undefined, { signal });
        }
        catch {
            break;
        }
    }
    options.signal?.throwIfAborted();
    throw new BusinessError('unavailable', code, message);
}
