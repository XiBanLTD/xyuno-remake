import { randomUUID } from 'node:crypto';
import { fields, requireValue, BusinessError } from '../rules.js';
import type { ApplicationPorts, ApplicationAccount } from '../ports/application.js';
export class ApplicationService {
    constructor(private readonly ports: ApplicationPorts) { }
    async standardModels(account: ApplicationAccount, configuration: string) {
        requireValue(account.grants.includes('chat:text'), 'permission_denied', '当前令牌没有模型调用权限。', 'forbidden');
        const policy = await this.ports.policy(account, configuration);
        const available = await this.listModels(account, policy.configuration_id);
        return {object: 'list', data: available.map(r => ({id: r.id, object: 'model',
            created: Math.floor(new Date(r.created_at).getTime() / 1000), owned_by: r.provider || 'openai-compatible'}))};
    }
    private async listModels(account: ApplicationAccount, configuration: string) {
        if (this.ports.admittedModels) {
            const models = await this.ports.admittedModels(account, configuration);
            const prices = new Map((await this.ports.repository.prices(models.map(model => model.id))).map(price => [price.model, price]));
            return models.filter(model => {
                const price = prices.get(model.id);
                return price?.enabled === true && model.pricing_ref === `price:${model.id}:${price.revision}`;
            });
        }
        return [{id: 'qwen3.7-plus', provider: 'lingxin', created_at: new Date(0), context_tokens: 12000,
            output_tokens: 0, audio_input: true, audio_output: true}, ...await this.ports.models(account, configuration)];
    }

    async synchronousChat(account: ApplicationAccount, body: Record<string, unknown>, headers: {
        conversation?: string;
        requestId?: string;
        configuration?: string;
    }) {
        requireValue(account.grants.includes('chat:text'), 'permission_denied', '当前令牌没有模型调用权限。', 'forbidden');
        requireValue(!headers.conversation, 'unsupported_parameter', '标准接口不自动读取产品会话，请提交完整 messages。');
        const requestId = headers.requestId || randomUUID();
        const configuration = headers.configuration || '';
        await this.ports.require(account, 'api.chat.completions', configuration);
        const actionId = `api:${account.id}:${requestId}`;
        try {
            await this.ports.auditStart({
                action_id: actionId,
                action: 'api.chat.completions',
                capability_id: 'api.chat.completions',
                account_id: account.id,
                tenant_id: account.tenant_id,
                app_id: configuration || null,
                api_path: '/v1/chat/completions',
                source: 'openai-compatible',
                request_id: requestId,
                status: 'running',
                metadata: { model: body.model || null },
            });
        }
        catch {
            // Audit storage should not turn a successful model response into a
            // failed OpenAI-compatible request; the next reconciliation can
            // rebuild this synchronous record from the request ID.
        }
        try {
            const result = await this.ports.generate(account, body, {
                requestId,
                configuration,
                signal: AbortSignal.timeout(190000),
            });
            const response = {
                id: 'chatcmpl_' + requestId,
                object: 'chat.completion',
                created: Math.floor(Date.now() / 1000),
                model: body.model,
                choices: [
                    {
                        index: 0,
                        message: { role: 'assistant', content: result.text },
                        finish_reason: 'stop',
                    },
                ],
                ...(result.usage ? { usage: result.usage } : {}),
            };
            try {
                await this.ports.auditFinish(actionId, 'completed', {
                    usage: result.usage || null,
                });
            }
            catch { /* Preserve the successful API response if audit storage is down. */ }
            return response;
        }
        catch (error) {
            try {
                await this.ports.auditFinish(actionId, 'failed', {}, {
                    code: (error as {
                        code?: unknown;
                    } | null)?.code || 'generation_failed',
                    message: (error as {
                        message?: unknown;
                    } | null)?.message || '生成未完成。',
                });
            }
            catch { /* Keep the original model error as the API result. */ }
            throw error;
        }
    }
    async models(account: ApplicationAccount, configuration: string) {
        requireValue(account.grants.includes('chat:text'), 'permission_denied', '当前令牌没有模型调用权限。', 'forbidden');
        const policy = await this.ports.policy(account, configuration);
        const available = await this.listModels(account, policy.configuration_id);
        const capabilities = available.some(model => model.id === 'qwen3.7-plus')
            ? await this.ports.upstreamCapabilities(account) : {};
        const signals = this.ports.modelSignals ? await this.ports.modelSignals(account) : null;
        const signal = (id: string) => signals ? signals.get(id) ?? '普通' : '暂无数据';
        const canUseVoice = account.grants.includes('chat:voice');
        const audioInput = canUseVoice && capabilities.audio_input === true;
        const audioOutput = canUseVoice && capabilities.audio_output === true;
        const authorizedModels = available.map((r) => r.id);
        const prices = new Map((await this.ports.repository.prices(authorizedModels)).map(price => [price.model, price]));
        const pricing = (model: string) => {
            const price = prices.get(model);
            const free = !price?.enabled || price.mode === 'free';
            return {
                mode: free ? 'free' : price.mode,
                free,
                currency: 'sandbox_microcredits',
                units_per_point: 1000000,
                rate_units: 1000,
                unit_price: free ? 0 : Number(price.unit_price),
                input_price: free ? 0 : Number(price.input_price),
                output_price: free ? 0 : Number(price.output_price),
                max_charge: free ? 0 : Number(price.max_charge),
                revision: price?.revision || 0,
                settlement: 'submission_snapshot',
            };
        };
        return {
            items: available.map(r => r.id === 'qwen3.7-plus' ? {
                id: r.id, signal: signal(r.id), provider: 'lingxin', text: true,
                audio: (audioInput && r.audio_input === true) || (audioOutput && r.audio_output === true),
                audio_input: audioInput && r.audio_input === true, audio_output: audioOutput && r.audio_output === true,
                unit: 'utf16', context: 12000, pricing: pricing(r.id),
            } : {id: r.id, signal: signal(r.id), provider: 'openai-compatible', text: true, audio: false,
                audio_input: false, audio_output: false, unit: 'estimated_tokens',
                context: r.context_tokens, output: r.output_tokens, pricing: pricing(r.id)}),
        };
    }
    async localConsent(account: ApplicationAccount, method: string, body: unknown, version: string) {
        fields(body, method === 'POST' ? ['version', 'accepted'] : []);
        if (method === 'POST')
            requireValue(body.version === version && body.accepted === true, 'invalid_consent', '请确认当前版本的协议。');
        const receipt = await this.ports.repository.localConsentVersion(account.id, method === 'POST' ? version : undefined);
        requireValue(receipt !== undefined, 'account_not_found', '账号不存在。', 'missing');
        return { version, accepted: receipt === version };
    }
    async capabilities(account: ApplicationAccount, configuration: string) {
        const capabilities = await this.ports.upstreamCapabilities(account);
        return {
            ...capabilities,
            business: {
                accounts: true,
                works: true,
                publications: true,
                personas: true,
                conversation_memory: true,
                server_generation: true,
                profile_extraction: true,
                assets: this.ports.assetsEnabled,
                ...this.ports.productCapabilities(),
            },
            v1023: {
                version: '1023',
                auth: {
                    mode: 'sk',
                    email: this.ports.emailEnabled,
                    password_reset: false,
                    identity_verification: false,
                },
                default_text_mode: 'non_streaming',
                deferred_routes: [
                    ...(!this.ports.emailEnabled ? ['register'] : []),
                    'forgot',
                    'identity',
                    'storyCreate',
                    'novelSquare',
                    'novelDetail',
                    'reader',
                    'readerMenu',
                    'usage',
                    'modelManage',
                    'points',
                    'membership',
                    'inviteReward',
                    'withdrawal',
                    'dressingStore',
                    'moments',
                    'youthMode',
                ],
                task_states: ['queued', 'running', 'completed', 'failed', 'cancelled', 'unknown', 'expired'],
                capabilities: await this.ports.accountCapabilities(account, configuration),
            },
        };
    }
    async presence(body: unknown) { fields(body, ['presence_id', 'active_session', 'voice_playing']); requireValue(typeof body.presence_id === 'string' && /^[a-zA-Z0-9-]{16,80}$/.test(body.presence_id), 'invalid_presence', '在线标识无效。'); requireValue(typeof body.active_session === 'boolean' && typeof body.voice_playing === 'boolean', 'invalid_presence', '在线状态无效。'); await this.ports.repository.guestPresence(body.presence_id, body.active_session, body.voice_playing); return { ok: true }; }
    async voicePresence(account: ApplicationAccount, playing: boolean) { try {
        await this.ports.repository.voicePresence(account.id, playing);
    }
    catch { /* Original presence writes are best effort. */ } }
    async requestTask(account: ApplicationAccount, requestId: string) { const id = await this.ports.repository.requestJob(account.id, requestId); if (!id)
        throw new BusinessError('missing', 'not_found', '请求尚未提交。'); return this.ports.task(account, id); }
    async enqueue(account: ApplicationAccount, id: string, kind: string, body: unknown, key: unknown) { const conversation = await this.ports.repository.findConversation(account.id, id); requireValue(conversation, 'not_found', '内容不存在或无权访问。', 'missing'); await this.ports.enforce(account, { kind: conversation.kind === 'story' ? 'story' : 'chat', work: conversation.work_snapshot }); await this.ports.require(account, `conversation.${kind}`, conversation.configuration_id); return this.ports.enqueue(account, id, kind, body, key); }
}
