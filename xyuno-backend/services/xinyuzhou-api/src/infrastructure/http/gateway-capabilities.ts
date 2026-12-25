import { BusinessError } from '../../shared/errors.js';
// Reads one upstream gateway JSON document with the caller's own credential only.
// It deliberately does not share GatewayJson: that client also sends the service token headers.
export async function upstreamJson(upstream: string, account: {
    credential?: string;
}, path: string) {
    let response;
    try {
        response = await fetch(upstream + path, {
            headers: { Authorization: `Bearer ${account.credential}` },
            signal: AbortSignal.timeout(10000),
            redirect: 'error',
        });
    }
    catch {
        throw new BusinessError(503, 'gateway_unavailable', '暂时无法连接服务，请稍后重试。');
    }
    if (!response.ok) {
        await response.body?.cancel();
        throw new BusinessError(503, 'gateway_unavailable', '暂时无法连接服务，请稍后重试。');
    }
    return response.json();
}
