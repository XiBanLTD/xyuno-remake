import type { InferenceAccount, InferenceRequest, InferenceOptions, GatewayOptions, GatewayPort, MediaPort } from '../ports/inference.js';
import { BusinessError } from '../rules.js';
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
        reject(signal!.reason);
        return;
    }
    const abort = () => {
        clearTimeout(timer);
        reject(signal!.reason);
    };
    const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
});
// The private execution route still validates the end user's SK and APP grant.
// It receives the complete context; no gateway-managed conversation is created.
export class LingxinInference {
    constructor(readonly gateway: GatewayPort, readonly media: MediaPort, readonly timeout = 180000, readonly beforeSubmission?: (account: InferenceAccount, request: InferenceRequest, configuration: string | undefined, signal?: AbortSignal, admissionVersion?: number) => Promise<string>) { }
    json(path: string, account: InferenceAccount, options?: GatewayOptions) { return this.gateway.json(path, account, options); }
    async budget(account: InferenceAccount, configuration: string, signal: AbortSignal) {
        const data = await this.json('/gateway/v1/configurations', account, {
            signal,
        });
        const configs = data.data || data.configurations || data.items || [];
        const selected = configuration
            ? configs.find((x) => x.id === configuration)
            : configs.find((x) => x.id === data.default) || configs[0];
        if (configuration && !selected)
            throw new BusinessError('forbidden', 'configuration_unavailable', '无权使用此应用配置。');
        return {
            budget: 12000,
            promptBudget: 10000,
            inputBudget: 2900,
            applicationCharacters: Number(selected?.application_characters) || 0,
            contextVersion: selected?.context_version || null,
        };
    }
    async generate(account: InferenceAccount, request: InferenceRequest, options: InferenceOptions = {}) {
        try {
            return await this.execute(account, request, options);
        }
        catch (error) {
            if ((error as {
                code?: string;
            }).code !== 'upstream_busy')
                throw error;
            // Gateway upstream_busy is reserved for admission/SN locks before a
            // supplier task starts (provider errors use lingxin_*). Still query the
            // durable request: a lost response or replay must not duplicate work.
            let status;
            try {
                status = await this.json(`/gateway/v1/requests/${encodeURIComponent(options.requestId!)}`, account, { onUsage: options.onUsage, signal: AbortSignal.any([
                        options.signal || new AbortController().signal, AbortSignal.timeout(10000),
                    ]) });
            }
            catch (lookup) {
                if ((lookup as {
                    code?: string;
                }).code === 'upstream_busy')
                    throw new BusinessError('unavailable', 'inference_unavailable', '正在确认原请求结果。');
                if ((lookup as {
                    code?: string;
                }).code !== 'request_not_found')
                    throw lookup;
                throw new BusinessError('rate_limited', 'inference_capacity', '当前并发已满，正在排队。');
            }
            if (status.status === 'failed' && status.error?.code === 'upstream_busy')
                throw new BusinessError('rate_limited', 'inference_capacity', '当前并发已满，正在排队。', { renew_request_id: true });
            // An existing running/completed/unknown request keeps its original ID.
            throw new BusinessError('unavailable', 'inference_unavailable', '正在确认原请求结果。');
        }
    }
    async execute(account: InferenceAccount, request: InferenceRequest, { requestId, signal, configuration, onEvent, onUsage, billingPurpose = 'user', parentRequestId, admissionVersion }: InferenceOptions = {}) {
        if (request.audio?.input || request.audio?.output) {
            if (this.beforeSubmission) configuration = await this.beforeSubmission(account, request, configuration, signal, admissionVersion);
            return this.media.generate(account, request, {
                requestId,
                signal,
                configuration,
                onEvent,
                onUsage,
                billingPurpose,
                parentRequestId,
            });
        }
        const bounded = AbortSignal.any([
            signal || new AbortController().signal,
            AbortSignal.timeout(this.timeout),
        ]);
        const deadline = Date.now() + this.timeout;
        let polling = false;
        while (Date.now() < deadline) {
            try {
                if (polling) {
                    const status = await this.json(`/gateway/v1/requests/${encodeURIComponent(requestId!)}`, account, { signal: bounded, onUsage });
                    if (status.status === 'completed') {
                        const content = status.result?.assistant_text ??
                            status.text ??
                            status.output_text ??
                            status.response?.text;
                        if (typeof content !== 'string' || !content.trim())
                            throw new BusinessError('upstream', typeof content === 'string' ? 'upstream_empty_response' : 'empty_response', '模型没有返回有效文字。');
                        return {
                            text: content,
                            request_id: requestId,
                            usage: status.usage ?? null,
                        };
                    }
                    if (['failed', 'cancelled', 'state_unknown'].includes(status.status))
                        throw new BusinessError(status.error?.code === 'content_rejected' ? 'unprocessable' : 'upstream', status.error?.code || 'inference_failed', status.error?.code === 'content_rejected' ? '内容未通过模型服务审核，原对话已保留。' : '上游任务未成功完成。');
                }
                else {
                    if (this.beforeSubmission) configuration = await this.beforeSubmission(account, request, configuration, bounded, admissionVersion);
                    const result = await this.json('/internal/v1/inference', account, {
                        method: 'POST',
                        body: { ...request, stream: false },
                        requestId,
                        billingPurpose,
                        parentRequestId,
                        configuration,
                        signal: bounded,
                        onUsage,
                    });
                    const choice = result.choices?.[0], content = choice?.message?.content;
                    if (choice?.finish_reason && choice.finish_reason !== 'stop')
                        throw new BusinessError('upstream', 'incomplete_response', '模型未完整结束回复，原对话已保留。');
                    if (typeof content !== 'string' || !content.trim())
                        throw new BusinessError('upstream', typeof content === 'string' && choice?.finish_reason === 'stop' ? 'upstream_empty_response' : 'empty_response', '模型没有返回有效文字。');
                    return {
                        text: content,
                        request_id: requestId,
                        usage: result.usage ?? null,
                    };
                }
            }
            catch (e) {
                if ((e as {
                    code?: string;
                }).code === 'request_in_progress' ||
                    (e as {
                        code?: string;
                    }).code === 'inference_unavailable')
                    polling = true;
                else if (polling && (e as {
                    code?: string;
                }).code === 'request_not_found')
                    polling = false;
                else
                    throw e;
            }
            await pause(500, bounded);
        }
        throw new BusinessError('gateway_timeout', 'inference_timeout', '模型任务尚未确认完成。');
    }
    async cancel(account: InferenceAccount, requestId: string, onUsage?: InferenceOptions['onUsage']) {
        let usage: unknown;
        try {
            await this.json(`/gateway/v1/requests/${encodeURIComponent(requestId!)}/cancel`, account, { method: 'POST', body: {}, signal: AbortSignal.timeout(10000),
                onUsage: async reported => { usage = reported; } });
        }
        catch {
            /* Gateway retains its own resource lease until a terminal result. */
        }
        if (usage != null && onUsage) await onUsage(usage);
    }
}
