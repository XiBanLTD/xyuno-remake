import { BusinessError } from '../../business/rules.js';
import type { GatewayPort, GatewayReply, InferenceAccount, GatewayOptions, InferenceCredential } from '../../business/ports/inference.js';
import { controlFetch } from '../http/control-request.js';
import { transportFailure } from './errors.js';
export class GatewayJson implements GatewayPort {
    constructor(readonly upstream: string, readonly credential: InferenceCredential) { }
    async json(path: string, account: InferenceAccount, { method = 'GET', body, requestId, configuration = '', signal, billingPurpose = 'user', parentRequestId, onUsage }: GatewayOptions = {}) {
        let response;
        const control = ['/gateway/v1/configurations', '/internal/v1/execution-policy',
            '/internal/v1/external/reserve'].includes(path);
        try {
            const options: RequestInit = {
                method,
                redirect: 'error',
                signal,
                headers: {
                    Authorization: `Bearer ${account.credential}`,
                    'X-Xinban-Service-Token': this.credential.token,
                    'X-Xinban-Billing-Purpose': billingPurpose,
                    ...(parentRequestId ? { 'X-Xinban-Parent-Request-ID': parentRequestId } : {}),
                    ...(requestId ? { 'Idempotency-Key': requestId } : {}),
                    ...(configuration ? { 'X-Xinban-Configuration': configuration } : {}),
                    ...(body ? { 'Content-Type': 'application/json' } : {}),
                },
                body: body ? JSON.stringify(body) : undefined,
            };
            response = control
                ? await controlFetch(this.upstream + path, options, 'control_unavailable', '配置与授权服务暂时繁忙，任务将在恢复后继续。')
                : await fetch(this.upstream + path, options);
        }
        catch (e) {
            if (signal?.aborted)
                throw signal.reason;
            if (e instanceof BusinessError)
                throw e;
            throw transportFailure(503, 'inference_unavailable', '模型执行服务暂不可用。');
        }
        let data: GatewayReply;
        try {
            data = await response.json();
        }
        catch {
            if (control && (response.ok || response.status >= 500))
                throw transportFailure(503, 'control_unavailable', '配置与授权服务响应中断，任务将在恢复后继续。');
            throw transportFailure(502, 'invalid_model_response', '模型执行服务返回了无效响应。');
        }
        if (data?.usage != null && onUsage) await onUsage(data.usage);
        if (!response.ok) {
            const code = typeof data.error?.code === 'string'
                ? data.error.code
                : 'inference_failed';
            if (control && response.status >= 500)
                throw transportFailure(503, 'control_unavailable', '配置与授权服务暂时不可用，任务将在恢复后继续。');
            throw transportFailure(response.status, code, code === 'configuration_sync_pending' ? '应用配置同步中，任务将在同步完成后继续。'
                : code === 'content_rejected' ? '内容未通过模型服务审核，原对话已保留。' : '模型请求未完成，请查询任务状态后再试。');
        }
        return data;
    }
}
