import type { ModelsUnit } from '../ports/inference-repositories.js';
import type { ProviderRow, ModelRoute, InferenceCredential, InferenceAccount } from '../ports/inference.js';
import { randomUUID } from 'node:crypto';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
import { BusinessError, fields, text, requireValue, revision, } from '../rules.js';
const providerView = ({ credential, ...row }: ProviderRow | ModelRoute) => ({
    ...row,
    has_credential: !!credential,
    ...(row.concurrency_used === undefined
        ? {}
        : { concurrency_used: Number(row.concurrency_used) }),
});
const identifiers = (value: unknown, name: string) => {
    requireValue(Array.isArray(value) && value.length <= 1000, 'invalid_field', `${name} 必须是标识列表。`);
    return [...new Set(value.map((v) => text(v, name, 200, true)))];
};
export class ModelRegistry {
    constructor(private readonly unit: ModelsUnit, private readonly credential: InferenceCredential) { }
    authorize(principal: unknown) {
        const account = principal as {
            role?: unknown;
        } | undefined;
        requireValue(account?.role === 'superadmin', 'permission_denied', '仅超级管理员可以配置模型供应商。', 'forbidden');
        return principal;
    }
    async manage(parts: string[], operation: 'read' | 'create' | 'update' | 'unsupported', body: unknown) {
        requireValue(['providers', 'models'].includes(parts[0]) && parts.length <= 2, 'not_found', '管理接口不存在。', 'missing');
        const provider = parts[0] === 'providers';
        if (operation === 'read' && parts.length === 1) {
            const rows = (await this.unit.repository.configurations([], provider)).rows;
            return { items: provider ? rows.map(providerView) : rows };
        }
        requireValue((operation === 'create' && parts.length === 1) ||
            (operation === 'update' && parts.length === 2), 'method_not_allowed', '使用新增或带 revision 的修改操作；停用请设置 enabled=false。', 'method_not_allowed');
        fields(body, provider
            ? [
                'name',
                'base_url',
                'api_key',
                'enabled',
                'revision',
                'concurrency_limit',
            ]
            : [
                'id',
                'provider_id',
                'upstream_model',
                'context_tokens',
                'output_tokens',
                'output_parameter',
                'allowed_tenants',
                'allowed_configurations',
                'enabled',
                'revision',
            ]);
        return this.unit.transaction(async (c) => {
            const old = parts[1]
                ? (await c.lockConfiguration([
                    parts[1],
                ], provider)).rows[0]
                : null;
            if (parts[1]) {
                requireValue(!!old, 'not_found', '配置不存在。', 'missing');
                revision(body, old.revision);
            }
            const data: Partial<ProviderRow> & Partial<ModelRoute> = { ...old, ...body };
            const enabled = data.enabled ?? true;
            requireValue(typeof enabled === 'boolean', 'invalid_field', 'enabled 必须是布尔值。');
            if (provider) {
                const concurrency = data.concurrency_limit ?? 0;
                requireValue(Number.isSafeInteger(concurrency) &&
                    concurrency >= 0 &&
                    concurrency <= 10000, 'invalid_concurrency', '供应商总并发须为 0～10000 的整数，0 表示不限制。');
                const name = text(data.name, 'name', 100, true), base = text(data.base_url, 'base_url', 2000, true);
                let url;
                try {
                    url = new URL(base);
                }
                catch {
                    throw new BusinessError('invalid', 'invalid_url', '供应商地址格式不正确。');
                }
                const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
                requireValue((url.protocol === 'https:' ||
                    (url.protocol === 'http:' && loopback)) &&
                    !url.username &&
                    !url.password &&
                    !url.search &&
                    !url.hash, 'invalid_url', '请使用无凭据、查询参数和片段的 HTTPS Base URL；本机服务可使用 HTTP。');
                const secret = body.api_key === undefined
                    ? old?.credential
                    : this.credential.seal(text(body.api_key, 'api_key', 4096, true));
                requireValue(!!secret, 'credential_required', '请输入供应商 API Key。');
                const row = (await c.saveProvider([
                    old?.id || id('provider'),
                    name,
                    url.href.replace(/\/$/, ''),
                    secret,
                    enabled,
                    concurrency,
                ])).rows[0];
                return providerView(row);
            }
            const modelId = old?.id || text(data.id, 'id', 100, true);
            await c.lockModel([
                'model-route:' + modelId,
            ]);
            requireValue(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(modelId) &&
                modelId !== 'qwen3.7-plus', 'invalid_model', '模型标识无效或已由灵芯保留。');
            requireValue(!old || body.id === undefined || body.id === old.id, 'invalid_model', '模型标识不能修改。');
            const providerId = text(data.provider_id, 'provider_id', 200, true);
            requireValue((await c.providerExists([
                providerId,
            ])).rows.length, 'provider_not_found', '供应商不存在。');
            requireValue(Number.isSafeInteger(data.context_tokens) &&
                data.context_tokens! >= 2048 &&
                data.context_tokens! <= 2000000 &&
                Number.isSafeInteger(data.output_tokens) &&
                data.output_tokens! > 0 &&
                data.output_tokens! < data.context_tokens!, 'invalid_budget', '请设置有效的总 Token 窗口与输出预留。');
            requireValue(['max_tokens', 'max_completion_tokens'].includes(data.output_parameter!), 'invalid_field', '请选择供应商支持的输出长度字段。');
            if (!old)
                requireValue(!(await c.modelExists([modelId]))
                    .rows.length, 'model_exists', '模型标识已存在。', 'conflict');
            const row = (await c.saveModel([
                modelId,
                providerId,
                text(data.upstream_model, 'upstream_model', 200, true),
                data.context_tokens!,
                data.output_tokens!,
                data.output_parameter!,
                identifiers(data.allowed_tenants ?? [], 'allowed_tenants'),
                identifiers(data.allowed_configurations ?? [], 'allowed_configurations'),
                enabled,
            ])).rows[0];
            return row;
        });
    }
    async available(account: InferenceAccount, configuration: string) {
        return (await this.unit.repository.available([account.tenant_id, configuration])).rows;
    }
    async resolve(account: InferenceAccount, model: unknown, configuration: string) {
        const row = (await this.unit.repository.resolve([model, account.tenant_id, configuration])).rows[0];
        requireValue(!!row, 'model_not_available', '模型不存在或未授权给当前应用。', 'forbidden');
        return row;
    }
}
