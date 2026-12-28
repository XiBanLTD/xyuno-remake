import {billingSelection} from './list-order.js';
import { readListSort } from '../list-sort.js';
import { ledgerFields, orderedPage } from './list-order.js';
import { BusinessError, fields, requireValue, text } from '../rules.js';
import type { BillingAccount, BillingOwner, BillingRepository, BillingAdjustment, BillingOutcome, BillingUnit } from '../ports/billing.js';
export const BILLING_MAX = 9000000000000000;
function amount(value: unknown, name: string, positive = false): number { requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= (positive ? 1 : 0) && value <= BILLING_MAX, 'invalid_billing_amount', `${name}必须是${positive ? '正' : '非负'}整数微积分。`); return value; }
function unwrap(outcome: BillingOutcome) { if (outcome.failure)
    throw new BusinessError(outcome.failure.kind, outcome.failure.code, outcome.failure.code === 'insufficient_balance' ? '可用积分不足。' : '计费操作未完成，请检查配置或请求标识。'); return outcome.value; }
export class BillingUseCase {
    constructor(private readonly unit: BillingUnit) { }
    migrate() { return this.unit.migrate(); }
    async owner(account: BillingAccount | null | undefined, c = this.unit.read): Promise<BillingOwner> {
        if (account?.tenant_id && account?.upstream_user_id)
            return [account.tenant_id, account.upstream_user_id];
        requireValue(typeof account?.id === 'string', 'billing_identity_required', '缺少计费账号。');
        const owner = await c.owner(account.id);
        requireValue(owner, 'billing_identity_required', '计费账号不存在。', 'missing');
        return owner;
    }
    async wallet(account: BillingAccount | null | undefined, client?: BillingRepository) {
        const c = client || this.unit.read;
        return c.wallet(await this.owner(account, c));
    }
    async entries(account: BillingAccount | null | undefined, { limit = 50, cursor, sort, kinds, entryId }: {
        limit?: number;
        sort?: string;
        kinds?:string;
        entryId?:unknown;
        cursor?: unknown;
    } = {}, client?: BillingRepository) {
        if (entryId !== undefined) {
            requireValue(typeof entryId === 'string' && /^[1-9][0-9]{0,18}$/.test(entryId) && BigInt(entryId) <= 9223372036854775807n,
                'invalid_pagination', '无效账本流水编号。');
            requireValue(cursor === undefined && sort === undefined && kinds === undefined,
                'invalid_pagination', '流水编号不能与账本分页、排序或类型筛选同时使用。');
            const c = client || this.unit.read;
            const items = await c.entries(await this.owner(account, c), null, 1, undefined, '', entryId);
            return {items, has_more:false, next_cursor:null};
        }
        requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', '分页大小应为1至100。');
        const order = readListSort('wallet-ledger',sort,String(cursor ?? ''),ledgerFields);
        if (order?.after) {
            const id = order.after.id;
            requireValue(/^\d{1,19}$/.test(id) && BigInt(id) <= 9223372036854775807n, 'invalid_pagination', '无效账本游标。');
        }
        requireValue(order || cursor === undefined || /^\d{1,18}$/.test(String(cursor)), 'invalid_pagination', '无效游标。');
        const c = client || this.unit.read;
        const rows = await c.entries(await this.owner(account, c), cursor ?? null, limit + 1, order,billingSelection(kinds,'kind'));
        if (order) return { ...orderedPage(rows,limit,order), has_more: rows.length > limit };
        const items = rows.slice(0, limit);
        return { items, has_more: rows.length > limit, next_cursor: rows.length > limit ? String(items.at(-1)!.id) : null };
    }
    async adjust(account: BillingAccount | null | undefined, { operationId, amount: value, reason, metadata = {} }: BillingAdjustment, client?: BillingRepository) {
        text(operationId, 'operationId', 180, true);
        text(reason, 'reason', 200, true);
        amount(Math.abs(value), 'amount', true);
        requireValue(metadata && typeof metadata === 'object' && !Array.isArray(metadata) && JSON.stringify(metadata).length <= 16000, 'invalid_billing_metadata', '无效记账详情。');
        const c = client || this.unit.read;
        return unwrap(await c.adjust(await this.owner(account, c), operationId, value, reason, JSON.stringify(metadata)));
    }
    credit(account: BillingAccount | null | undefined, options: BillingAdjustment, client?: BillingRepository) { amount(options.amount, 'amount', true); return this.adjust(account, options, client); }
    debit(account: BillingAccount | null | undefined, options: BillingAdjustment, client?: BillingRepository) { amount(options.amount, 'amount', true); return this.adjust(account, { ...options, amount: -options.amount }, client); }
    refund(account: BillingAccount | null | undefined, options: BillingAdjustment, client?: BillingRepository) { return this.credit(account, options, client); }
    async prices(client?: BillingRepository) {
        return { default_mode: 'free', currency: 'sandbox_microcredits', units_per_point: 1000000, rate_units: 1000,
            items: await (client || this.unit.read).prices() };
    }
    async releasePrice(model: unknown, reference: unknown) {
        text(model, 'model', 200, true);
        const price = (await this.unit.read.prices()).find(item => item.model === model);
        requireValue(price?.enabled === true && Number.isSafeInteger(Number(price.revision)) && Number(price.revision) > 0,
            'model_price_unavailable', '模型没有已启用的价格策略。', 'conflict');
        const pricing_ref = `price:${model}:${price.revision}`;
        // Q13/D3: the common revision_conflict code, with the current revision so the caller can see which version is now valid.
        if (reference !== pricing_ref) throw new BusinessError('conflict', 'revision_conflict', '模型价格版本已变化。', { revision: Number(price.revision) });
        return { ...price, model, pricing_ref };
    }
    async setPrice(model: unknown, body: unknown, actor: unknown, client?: BillingRepository) {
        text(model, 'model', 200, true);
        const modelId = model as string;
        fields(body, ['mode', 'enabled', 'unit_price', 'input_price', 'output_price', 'max_charge', 'revision']);
        requireValue(typeof body.mode === 'string' && ['free', 'per_success', 'characters', 'tokens'].includes(body.mode), 'invalid_price_mode', '无效计费模式。');
        requireValue(model !== 'qwen3.7-plus' || body.mode !== 'tokens', 'usage_unavailable', '芯伴桥接不提供真实 token usage，请使用免费、按成功次数或字符计费。');
        requireValue(body.enabled === undefined || typeof body.enabled === 'boolean', 'invalid_price', 'enabled必须为布尔值。');
        requireValue(typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0, 'revision_required', '请提供价格版本。');
        const p = Object.fromEntries(['unit_price', 'input_price', 'output_price', 'max_charge'].map((k) => [k, amount(body[k] ?? 0, k)]));
        const mode = body.mode;
        requireValue(mode === 'free' ? !p.unit_price && !p.input_price && !p.output_price && !p.max_charge
            : mode === 'per_success' ? p.unit_price > 0 && !p.input_price && !p.output_price && p.max_charge > 0
                : !p.unit_price && (p.input_price > 0 || p.output_price > 0) && p.max_charge > 0, 'invalid_price', '每个模型只能选择一种计费方式，付费模式必须配置单次扣费上限。');
        const run = async (c: BillingRepository) => {
            await c.lockPrice(modelId);
            const old = await c.priceRevision(modelId);
            requireValue((old || 0) === body.revision, 'revision_conflict', '价格已更新，请刷新。', 'conflict');
            return c.savePrice({ model: modelId, mode, enabled: (body.enabled ?? true) as boolean, unit_price: p.unit_price, input_price: p.input_price, output_price: p.output_price, max_charge: p.max_charge, actor: String((actor && typeof actor === 'object' && 'id' in actor ? actor.id : undefined) || actor || '').slice(0, 200) });
        };
        return client ? run(client) : this.unit.transaction(run);
    }
    async reconcile() {
        return unwrap(await this.unit.read.reconcile());
    }
}
