import {thinkingLevels, thinkingParameters} from '@xinyuzhou/contracts/model-thinking';
import type { ProviderExecutionsRepository } from '../ports/inference-repositories.js';
import type { InferenceAccount, InferenceOptions, InferenceRequest, InferenceStrategy, InferenceCredential, InferenceMessage, ModelRegistryPort, GatewayPort, ProviderTransport, ProviderLeasePort } from '../ports/inference.js';
import { BusinessError, requireValue, fields } from '../rules.js';
import { reportedTokenUsage, type TokenUsage } from './token-usage.js';
import { fingerprint } from '../idempotency/mutation.js';
// Deliberate upper estimate for providers without a known tokenizer: UTF-8 bytes
// plus message framing. Report estimated_tokens, never a fabricated exact usage.
export const estimatedTokens = (value: string) => Buffer.byteLength(value, 'utf8');
export const messageTokens = (messages: readonly InferenceMessage[]) => estimatedTokens(JSON.stringify(messages)) + messages.length * 32 + 32;
export class HttpProviderInference {
    readonly running = new Map<string, AbortController>();
    constructor(private readonly unit: {
        repository: ProviderExecutionsRepository;
    }, readonly registry: ModelRegistryPort, readonly gateway: GatewayPort, readonly credential: InferenceCredential, readonly transport: ProviderTransport, readonly leasePort: ProviderLeasePort, readonly timeout = 180000) { }
    async policy(account: InferenceAccount, configuration: string, signal?: AbortSignal) {
        return this.gateway.json('/internal/v1/execution-policy', account, {
            configuration,
            signal,
        });
    }
    async budget(account: InferenceAccount, configuration: string, signal: AbortSignal, model: string) {
        const policy = await this.policy(account, configuration, signal);
        const route = await this.registry.resolve(account, model, policy.configuration_id);
        return {
            budget: route.context_tokens - route.output_tokens,
            promptBudget: route.context_tokens - route.output_tokens,
            inputBudget: route.context_tokens - route.output_tokens,
            applicationCharacters: messageTokens(policy.messages),
            measure: estimatedTokens,
            unit: 'estimated_tokens',
            envelope: 32,
            contextVersion: fingerprint({ policy, route }),
        };
    }
    async generate(account: InferenceAccount, request: unknown, { requestId, signal, configuration = '', billingPurpose = 'user', parentRequestId, admissionVersion }: InferenceOptions = {}) {
        fields(request, [
            'model',
            'messages',
            'stream',
            'temperature',
            'top_p',
            'max_tokens',
            'max_completion_tokens',
        ]);
        requireValue(request.stream === undefined || request.stream === false, 'unsupported_parameter', '当前通道仅支持非流式文本。');
        requireValue(Array.isArray(request.messages) &&
            request.messages.length > 0 &&
            request.messages.length <= 10000, 'invalid_request', 'messages 必须是非空文本消息列表。');
        for (const message of request.messages) {
            fields(message, ['role', 'content']);
            requireValue(['system', 'developer', 'user', 'assistant'].includes(message.role as string) &&
                typeof message.content === 'string' &&
                !message.content.includes('\0'), 'invalid_request', '仅支持文本消息。');
        }
        requireValue(request.messages.at(-1).role === 'user', 'invalid_request', '最后一条消息必须是 user。');
        for (const [key, max] of [
            ['temperature', 2],
            ['top_p', 1],
        ] as const)
            if (request[key] !== undefined)
                requireValue(typeof request[key] === 'number' &&
                    request[key] >= 0 &&
                    request[key] <= max, 'invalid_parameter', `${key} 超出范围。`);
        requireValue(request.max_tokens === undefined ||
            request.max_completion_tokens === undefined, 'invalid_parameter', '不能同时设置两个输出长度字段。');
        requireValue(/^[a-f0-9-]{36}$/i.test(requestId || ''), 'invalid_request_id', '请求需要稳定 UUID。');
        const fp = fingerprint({ request, configuration, billingPurpose, parentRequestId });
        const policy = await this.policy(account, configuration, signal);
        const route = await this.registry.resolve(account, request.model, policy.configuration_id);
        requireValue(admissionVersion === undefined || route.admission_version === admissionVersion, 'model_not_available', '模型发布版本已更新，请重试。', 'conflict');
        requireValue(route.thinking_level === undefined || thinkingLevels(route.upstream_model).includes(route.thinking_level),
            'invalid_thinking_level', '该模型不支持此思考档位。');
        const thinking = route.thinking_level === undefined ? {} : thinkingParameters(route.thinking_level);
        const messages = [...policy.messages, ...request.messages];
        const output = (request.max_tokens ??
            request.max_completion_tokens ??
            route.output_tokens) as number;
        requireValue(Number.isSafeInteger(output) &&
            output > 0 &&
            output <= route.output_tokens, 'invalid_parameter', '输出长度超过模型配置上限。');
        requireValue(messageTokens(messages) + output <= route.context_tokens, 'context_length_exceeded', '请求与输出预留超过模型上下文预算。');
        const reservation = {
            model: request.model,
            policy_hash: policy.policy_hash,
            messages,
            max_output_tokens: output,
        };
        await this.unit.repository.prepare([
            account.id,
            requestId,
            fp,
            route.id,
            configuration,
            JSON.stringify(reservation),
        ]);
        let saved = (await this.unit.repository.execution([account.id, requestId])).rows[0];
        requireValue(saved.fingerprint === fp, 'idempotency_conflict', '同一请求 ID 不能提交不同输入。', 'conflict');
        const finish = async (body: unknown) => this.gateway.json('/internal/v1/external/finish', account, {
            method: 'POST',
            requestId,
            configuration: saved.configuration_id,
            billingPurpose,
            parentRequestId,
            body,
            signal: AbortSignal.timeout(10000),
        });
        const recoverResult = async () => {
            await this.leasePort.releaseCompleted(account, requestId!);
            const result = await finish(saved.response);
            requireValue(result.status === 'completed', result.error?.code || 'provider_result_unknown', '模型执行结果未被网关确认。', 'upstream');
            await this.unit.repository.complete([account.id, requestId]);
            return { ...saved.response!, request_id: requestId };
        };
        if (saved.status === 'failed')
            throw new BusinessError('upstream', saved.error_code || 'provider_result_unknown', '此前请求未成功完成，不会自动重新调用供应商。');
        if (saved.response)
            return recoverResult();
        requireValue(saved.status === 'prepared', 'provider_result_unknown', '请求已提交但结果尚未确认，不会重复发送；请查询原任务。', 'conflict');
        const leaseOwner = await this.leasePort.acquire(account, requestId!, route);
        try {
            await this.registry.assertAdmission?.(account, route, policy.configuration_id);
            const reserved = await this.gateway.json('/internal/v1/external/reserve', account, {
                method: 'POST',
                requestId,
                configuration: saved.configuration_id,
                billingPurpose,
                parentRequestId,
                body: saved.reservation,
                signal,
            });
            requireValue(reserved.request.status === 'running', reserved.request.error?.code || 'provider_result_unknown', '此前执行已结束，不会重复调用供应商。', 'upstream');
            // Only the owner of the live provider lease may commit submission.
            // Any crash after this point is ambiguous and cannot trigger resubmission.
            await this.leasePort.submit(account, requestId!, leaseOwner, route.upstream_model);
        }
        catch (e) {
            await this.leasePort.release(account, requestId!, leaseOwner);
            throw e;
        }
        const controller = new AbortController(), key = account.id + ':' + requestId;
        const bounded = AbortSignal.any([
            controller.signal,
            signal || new AbortController().signal,
            AbortSignal.timeout(this.timeout),
        ]);
        this.running.set(key, controller);
        let renewing = false;
        const heartbeat = setInterval(async () => {
            if (renewing)
                return;
            renewing = true;
            try {
                const state = await this.gateway.json('/internal/v1/external/heartbeat', account, {
                    method: 'POST',
                    body: {},
                    requestId,
                    configuration: saved.configuration_id,
                    signal: AbortSignal.timeout(10000),
                });
                if (state.status !== 'running')
                    controller.abort();
            }
            catch {
                controller.abort();
            }
            finally {
                renewing = false;
            }
        }, 20000);
        heartbeat.unref();
        let usage: Record<string, number> | null = null;
        let observedUsage: TokenUsage | null = null;
        let transportComplete = false;
        let supplierRequestId: string | null = null, supplierResponseId: string | null = null;
        try {
            const response = await this.transport.send(route.base_url + '/chat/completions', this.credential.open(route.credential), {
                model: route.upstream_model,
                ...thinking,
                messages: saved.reservation.messages,
                stream: false,
                [route.output_parameter]: output,
                ...(request.temperature !== undefined
                    ? { temperature: request.temperature }
                    : {}),
                ...(request.top_p !== undefined ? { top_p: request.top_p } : {}),
            }, bounded);
            supplierRequestId = response.supplierRequestId ?? null;
            if (!response.ok) {
                transportComplete = true;
                observedUsage = reportedTokenUsage(await response.readErrorUsage());
                throw new BusinessError('upstream', response.rateLimited
                    ? 'provider_rate_limited'
                    : 'provider_rejected', '供应商拒绝了请求。');
            }
            const result = await response.read();
            transportComplete = true;
            supplierResponseId = typeof result.id === 'string' ? result.id : null;
            observedUsage = reportedTokenUsage(result.usage);
            // The gateway's billing payload preserves its original validation
            // and three-counter contract. Partial counters remain measurable.
            if (observedUsage?.prompt_tokens !== undefined && observedUsage.completion_tokens !== undefined && observedUsage.total_tokens !== undefined) {
                const { prompt_tokens, completion_tokens, total_tokens } = observedUsage;
                usage = { prompt_tokens, completion_tokens, total_tokens };
            }
            const choice = result.choices?.[0];
            requireValue(choice?.finish_reason === 'stop', 'incomplete_response', '模型没有完整结束回复，原对话已保留。', 'upstream');
            if (typeof choice.message?.content !== 'string' || !choice.message.content.trim())
                throw new BusinessError('upstream', typeof choice.message?.content === 'string' ? 'upstream_empty_response' : 'empty_response', '模型未返回有效文字。');
            saved.response = { text: choice.message.content, usage };
            await this.unit.repository.saveResponse([account.id, requestId, JSON.stringify(saved.response), observedUsage, supplierRequestId, supplierResponseId]);
            return await recoverResult();
        }
        catch (e) {
            // If a response is already durable, a later retry can finalize it without
            // recontacting the provider. Keep the gateway lease until then.
            if (saved.response)
                throw e;
            const code = e instanceof BusinessError ? e.code : 'provider_result_unknown';
            await this.unit.repository.fail([account.id, requestId, code, observedUsage, supplierRequestId, supplierResponseId]);
            const failureUsage = observedUsage && Object.fromEntries(
                Object.entries(observedUsage).filter(([key]) => ['prompt_tokens', 'completion_tokens', 'total_tokens'].includes(key))
            );
            await finish({ error_code: code, ...(failureUsage && !observedUsage?.invalid_total && { usage: failureUsage }) }).catch(() => { });
            throw new BusinessError('upstream', code, '模型请求未完成，未自动重发；原对话已保留。');
        }
        finally {
            clearInterval(heartbeat);
            this.running.delete(key);
            if (transportComplete)
                await this.leasePort.release(account, requestId!, leaseOwner);
        }
    }
    async cancel(account: InferenceAccount, requestId: string) {
        this.running.get(account.id + ':' + requestId)?.abort();
    }
}
export class InferenceService {
    constructor(readonly lingxin: InferenceStrategy, readonly external: InferenceStrategy, readonly executions: ProviderExecutionsRepository) { }
    budget(account: InferenceAccount, configuration: string, signal: AbortSignal, model = 'qwen3.7-plus') {
        return (model === 'qwen3.7-plus' ? this.lingxin : this.external).budget(account, configuration, signal, model);
    }
    generate(account: InferenceAccount, request: InferenceRequest, options: InferenceOptions) {
        if (request.model !== 'qwen3.7-plus') return this.external.generate(account, request, options);
        const { requestId } = options;
        requireValue(!!requestId, 'invalid_request_id', '请求需要稳定 ID。');
        return this.lingxin.generate(account, request, { ...options, onUsage: raw => this.recordGatewayUsage(account.id, requestId, raw) });
    }
    private async recordGatewayUsage(accountId: string, requestId: string, raw: unknown) {
        const usage = reportedTokenUsage(raw);
        if (usage) await this.executions.observeGatewayUsage(accountId, requestId, usage);
    }
    async cancel(account: InferenceAccount, requestId: string) {
        await this.external.cancel(account, requestId);
        // External HTTP termination is handled by its owner; do not prematurely
        // release its gateway reservation while its transport is still active.
        const rows = await this.executions.exists([account.id, requestId]);
        if (!rows.rows.length)
            await this.lingxin.cancel(account, requestId, raw => this.recordGatewayUsage(account.id, requestId, raw));
    }
}
