import { fields, requireValue } from '../rules.js';
import type { BenefitPolicy, PurposePolicy, PurposeRule, Tier } from '../ports/wallet.js';
export const POINT = 1_000_000;
export const FREE_MODEL = 'qwen3.7-plus';
export const CORE_PURPOSES = ['turn', 'replace', 'candidate', 'rewrite'] as const;
export const MEMORY_PURPOSES = ['summary', 'short', 'long', 'regenerate'] as const;
export const PURPOSES: readonly string[] = [...CORE_PURPOSES, ...MEMORY_PURPOSES];
export const PURPOSE_LABELS: Record<string, string> = { turn: '正常聊天', replace: '修改后发送', candidate: '重新生成', rewrite: 'AI 改写', summary: '滚动摘要', short: '短期记忆', long: '长期记忆', regenerate: '手动重新生成记忆' };
const MAX_PRICE = 9_000_000_000_000_000;
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/;
export const defaultPurposePolicy = (): PurposePolicy => ({ revision: 0, rules: [], settings: { short_memory: { charge_below: 15, default_interval: 15 } } });
export const defaultBenefitPolicy = (): BenefitPolicy => ({ revision: 0, daily_plan: false, opening: 0, daily: 20, free_rounds: 20, tiers: [], rewards: defaultRewards([]) });
export const BUCKETS = ['general', 'free', 'timed', 'timed_general'] as const;
export function defaultRewards(tiers: readonly Tier[]) {
    const sources: Record<string, { bucket: string }> = { registration: { bucket: 'general' }, checkin: { bucket: 'timed_general' } };
    for (const tier of tiers) { sources[`${tier.id}:opening`] = { bucket: 'general' }; sources[`${tier.id}:daily`] = { bucket: 'timed_general' }; }
    return { sources, limits: { timed: { limit: 9999, overflow: 'partial' as const }, timed_general: { limit: 9999, overflow: 'partial' as const } } };
}
/** Free rate that actually applies: an opted-out or zero-priced row never takes free credit. */
export const effectiveFreePrice = (rule: Pick<PurposeRule, 'price' | 'free_price' | 'allow_free'>) => rule.allow_free && rule.price > 0 ? rule.free_price : 0;
export const chargeMode = (price: number, freePrice: number) => freePrice ? 'free_first' : price ? 'general_only' : 'free';
const wholeNumber = (value: unknown, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
export function validatePurposePrices(body: unknown, current: PurposePolicy): { rules: PurposeRule[]; settings: PurposePolicy['settings'] } {
    fields(body, ['expected_revision', 'rules', 'settings']);
    requireValue(wholeNumber(body.expected_revision, 2147483647), 'invalid_price', '请提交当前版本号。');
    requireValue(Array.isArray(body.rules) && body.rules.length >= 1 && body.rules.length <= 400, 'invalid_price', '请提交完整的用途价格。');
    const seen = new Set<string>(), rules: PurposeRule[] = [];
    for (const row of body.rules as unknown[]) {
        fields(row, ['purpose', 'model', 'price', 'free_price', 'allow_free']);
        const { purpose, model, price, free_price, allow_free } = row;
        requireValue(typeof purpose === 'string' && PURPOSES.includes(purpose) && typeof model === 'string' && MODEL_ID.test(model), 'invalid_price', '用途或模型标识无效。');
        const key = `${purpose}/${model}`;
        requireValue(!seen.has(key), 'invalid_price', `用途价格重复：${key}。`);
        seen.add(key);
        requireValue(wholeNumber(price, MAX_PRICE) && wholeNumber(free_price, MAX_PRICE) && typeof allow_free === 'boolean', 'invalid_price', '单价必须是 0 至 9e15 的整数微积分，允许免费电量须为布尔值。');
        requireValue(!allow_free || ((free_price as number) > 0 && (price as number) > 0), 'invalid_price', '允许使用免费电量时，通用单价与免费单价都须大于 0。');
        requireValue(model !== FREE_MODEL || (price === 0 && free_price === 0 && !allow_free), 'invalid_price', '免费模型固定为 0，不可改价或开启抵扣。');
        rules.push({ purpose, model, price: price as number, free_price: free_price as number, allow_free });
    }
    let settings = current.settings;
    if (body.settings !== undefined) {
        fields(body.settings, ['short_memory']);
        const short = body.settings.short_memory;
        fields(short, ['charge_below', 'default_interval']);
        requireValue([short.charge_below, short.default_interval].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 5 && n <= 20),
            'invalid_price', '短期记忆的收费线和默认周期均须为 5 至 20 轮的整数。');
        settings = { short_memory: { charge_below: short.charge_below as number, default_interval: short.default_interval as number } };
    }
    return { rules: rules.sort((a, b) => (a.purpose + a.model).localeCompare(b.purpose + b.model)), settings };
}
const samePurposeContent = (a: { rules: PurposeRule[]; settings: unknown }, b: PurposePolicy) => JSON.stringify(sortKeys([a.rules, a.settings])) === JSON.stringify(sortKeys([[...b.rules].sort((x, y) => (x.purpose + x.model).localeCompare(y.purpose + y.model)), b.settings]));
export const unchangedPurposePrices = samePurposeContent;
const points = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000;
export function validateBenefits(body: unknown, current: BenefitPolicy): Omit<BenefitPolicy, 'revision'> {
    fields(body, ['expected_revision', 'daily_plan', 'opening', 'daily', 'free_rounds', 'tiers', 'rewards']);
    requireValue(wholeNumber(body.expected_revision, 2147483647), 'invalid_benefits', '请提交当前版本号。');
    const dailyPlan = body.daily_plan === undefined ? current.daily_plan : body.daily_plan;
    requireValue(typeof dailyPlan === 'boolean', 'invalid_benefits', 'daily_plan 必须是布尔值。');
    requireValue(!current.daily_plan || dailyPlan, 'invalid_benefits', '每日权益启用后不能关闭。');
    const opening = body.opening ?? current.opening, daily = body.daily ?? current.daily, freeRounds = body.free_rounds ?? current.free_rounds;
    requireValue(points(opening) && points(daily), 'invalid_benefits', '电量须为 0 到 1,000,000 的整数。');
    requireValue(typeof freeRounds === 'number' && Number.isInteger(freeRounds) && freeRounds >= 1 && freeRounds <= 9999, 'invalid_benefits', '每日 FREE 次数须为 1 至 9999 的整数。');
    const tiersInput = body.tiers ?? current.tiers;
    requireValue(Array.isArray(tiersInput) && tiersInput.length <= 12, 'invalid_benefits', '会员档位最多 12 档。');
    const ids = new Set<string>(), tiers: Tier[] = [];
    for (const tier of tiersInput as unknown[]) {
        fields(tier, ['id', 'name', 'opening', 'daily', 'unlimited']);
        requireValue(typeof tier.id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(tier.id) && !ids.has(tier.id), 'invalid_benefits', '会员商品编号无效或重复。');
        requireValue(typeof tier.name === 'string' && tier.name.trim().length > 0 && [...tier.name].length <= 30, 'invalid_benefits', '档位名称为 1 至 30 个字符。');
        requireValue(points(tier.opening) && points(tier.daily) && typeof tier.unlimited === 'boolean', 'invalid_benefits', '档位电量须为 0 到 1,000,000 的整数。');
        ids.add(tier.id);
        tiers.push({ id: tier.id, name: tier.name.trim(), opening: tier.opening as number, daily: tier.daily as number, unlimited: tier.unlimited });
    }
    const required = rewardKeys(tiers);
    const rewardsInput = body.rewards ?? { sources: Object.fromEntries(Object.entries(current.rewards.sources).filter(([key]) => required.includes(key))), limits: current.rewards.limits };
    const rewards = validateRewards(rewardsInput, tiers, dailyPlan, { opening: opening as number });
    return { daily_plan: dailyPlan, opening: opening as number, daily: daily as number, free_rounds: freeRounds, tiers, rewards };
}
const rewardKeys = (tiers: readonly Tier[]) => ['registration', 'checkin', ...tiers.flatMap(t => [`${t.id}:opening`, `${t.id}:daily`])];
function validateRewards(input: unknown, tiers: Tier[], dailyPlan: boolean, ordinary: { opening: number }): BenefitPolicy['rewards'] {
    fields(input, ['sources', 'limits']);
    const required = rewardKeys(tiers);
    const given = input.sources as Record<string, unknown> | undefined;
    fields(given, required);
    const sources: Record<string, { bucket: string }> = {};
    for (const key of required) {
        const source = given![key] ?? defaultRewards(tiers).sources[key];
        fields(source, ['bucket']);
        const bucket = source.bucket;
        requireValue(typeof bucket === 'string' && (BUCKETS as readonly string[]).includes(bucket), 'invalid_benefits', '请选择有效的奖励发放方式。');
        if (dailyPlan) {
            const allowed = key === 'registration' ? ['general', 'free'] : key.endsWith(':opening') ? ['general'] : ['timed_general'];
            requireValue(allowed.includes(bucket as string), 'invalid_benefits', '签到与会员每日只发限时通用电量，注册赠电永久有效，会员开通只发永久通用电量。');
        }
        sources[key] = { bucket: bucket as string };
    }
    fields(input.limits, ['timed', 'timed_general']);
    const limits = {} as BenefitPolicy['rewards']['limits'];
    for (const key of ['timed', 'timed_general'] as const) {
        const cap = (input.limits as Record<string, unknown>)[key];
        fields(cap, ['limit', 'overflow']);
        requireValue(typeof cap.limit === 'number' && Number.isInteger(cap.limit) && cap.limit >= 1 && cap.limit <= 1_000_000 && ['partial', 'reject'].includes(cap.overflow as string),
            'invalid_benefits', '请核对限时电量持有上限和超额处理方式。');
        limits[key] = { limit: cap.limit, overflow: cap.overflow as 'partial' | 'reject' };
    }
    const timedBuckets = ['timed', 'timed_general'];
    for (const tier of [{ id: 'registration', opening: ordinary.opening }, ...tiers.map(t => ({ id: `${t.id}:opening`, opening: t.opening }))]) {
        const bucket = sources[tier.id]?.bucket;
        if (timedBuckets.includes(bucket)) requireValue(tier.opening <= limits[bucket as 'timed' | 'timed_general'].limit, 'invalid_benefits', '开通赠电高于限时电量持有上限。');
    }
    return { sources, limits };
}
export const unchangedBenefits = (next: Omit<BenefitPolicy, 'revision'>, current: BenefitPolicy) => {
    const content = ({ daily_plan, opening, daily, free_rounds, tiers, rewards }: Omit<BenefitPolicy, 'revision'>) => ({ daily_plan, opening, daily, free_rounds, tiers, rewards });
    return JSON.stringify(sortKeys(content(next))) === JSON.stringify(sortKeys(content(current)));
};
function sortKeys(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sortKeys(v)]));
    return value;
}
