import { BusinessError, requireValue } from '../../business/rules.js';
import type { ProviderTransport, ProviderReply, ProviderResponse } from '../../business/ports/inference.js';
async function responseJson(response: Response, signal: AbortSignal): Promise<ProviderReply> {
    const reader = response.body?.getReader();
    requireValue(!!reader, 'invalid_model_response', '模型响应为空。', 'upstream');
    const chunks = [];
    let length = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            length += value.length;
            requireValue(length <= 2 * 1024 * 1024, 'invalid_model_response', '模型响应超过大小限制。', 'upstream');
            chunks.push(value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    catch (e) {
        await reader.cancel().catch(() => { });
        // A deadline while reading a partial body leaves the supplier outcome unknown.
        if (signal.aborted) throw signal.reason;
        if (e instanceof BusinessError)
            throw e;
        throw new BusinessError('upstream', 'invalid_model_response', '模型未返回完整 JSON。');
    }
}
export class HttpProviderTransport implements ProviderTransport {
    async send(url: string, token: string, body: unknown, signal: AbortSignal): Promise<ProviderResponse> {
        const response = await fetch(url, {
            method: 'POST', redirect: 'error', signal,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        return {
            // The provider HTTP request ID is distinct from body.id and our local request key.
            supplierRequestId: response.headers.get('x-request-id'),
            ok: response.ok,
            rateLimited: response.status === 429,
            read: () => responseJson(response, signal),
            readErrorUsage: async () => {
                if (!response.headers.get('content-type')?.includes('json')) {
                    await response.body?.cancel();
                    return null;
                }
                try {
                    return (await responseJson(response, signal))?.usage;
                } catch {
                    // A rejected HTTP response already determines the outcome.
                    // A malformed/truncated error body supplies no usable counts.
                    return null;
                }
            },
        };
    }
}
