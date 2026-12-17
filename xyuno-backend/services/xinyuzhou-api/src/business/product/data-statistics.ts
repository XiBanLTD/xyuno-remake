import {billingSelection} from '../billing/list-order.js';
import { createHash } from 'node:crypto';
import type { AdminReadRequest, AdminScope } from '../ports/product-operations-admin.js';
import { rankingColumns, type StatisticsFilter } from '../ports/data-statistics.js';
import { requireValue, text } from '../rules.js';
import { enumValue } from './values.js';

const dayMs = 86400000;
const day = (ms: number) => new Date(ms).toISOString().slice(0,10);
export function billingDay(value: string | null | undefined): string {
    if (!value) return '';
    const time = Date.parse(value+'T00:00:00Z');
    requireValue(/^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') &&
        Number.isFinite(time) && day(time)===value,'invalid_date','账期日期须为有效的 YYYY-MM-DD。');
    return value;
}
export function statisticsPath(path: string) {
    return ['/data-statistics/overview','/data-statistics/users','/data-statistics/trends','/model-usage/summary'].includes(path) ||
        /^\/accounts\/[^/]+\/data-statistics$/.test(path);
}
export async function readStatistics(c: AdminScope,{tenant,query,path,actor}: AdminReadRequest) {
    const target = text(query.tenant_id || '', 'tenant_id', 120);
    requireValue(!tenant || !target || target===tenant,'permission_denied','只能查看本租户统计。','forbidden');
    const now = Date.now();
    const to = billingDay(query.date_to) || day(now + 8*3600000);
    const from = billingDay(query.date_from) || day(Date.parse(to)-6*dayMs);
    requireValue(from<=to && Date.parse(to)-Date.parse(from)<90*dayMs,'invalid_date','统计日期须为连续 1 至 90 天。');
    const account = path.startsWith('/accounts/') ? path.split('/')[2] : query.account_id || null;
    const scope = tenant || target || null;
    if (account) requireValue((await c.repository.billingAccount([text(account,'account_id',120,true),scope])).rows.length,
        'not_found','账号不存在或无权访问。','missing');
    requireValue(!query.model_version,'unsupported_filter','历史执行未记录模型版本，不能按模型版本筛选。');
    const filter: StatisticsFilter = { pricingRef:text(query.pricing_ref||'','pricing_ref',240),
        priceRevision:text(query.price_revision||'','price_revision',40),modelVersion:text(query.model_version||'','model_version',40),tenant:scope, account, from,to,
        user:text(query.user_id||'','user_id',180),model:text(query.model||'','model',200),request:text(query.request_id||'','request_id',180),
        channel:billingSelection(query.channel,'channel'),
        status:billingSelection(query.status,'status'),
        purpose:enumValue(query.purpose||'',['','user','summary','profile','system_preview','unknown'],'purpose') };
    const window = {date_from:from,date_to:to,timezone:'Asia/Shanghai'};
    const meta = {window,as_of:new Date(now).toISOString(),measurement_version:1,scope:{tenant_id:scope,account_id:account}};
    const repo = c.repository.statistics;
    const overview = path==='/data-statistics/overview' || path.startsWith('/accounts/');
    if (query.include) {
        requireValue(overview && query.include==='content','invalid_field','该统计视图不支持此 include。');
        return {...meta,content:await repo.contentSummary(filter)};
    }
    await c.requireBilling();
    if (path === '/data-statistics/users') {
        const [metric, order, ...rest] = (query.sort || 'total_tokens').split(':');
        const sort = enumValue(metric,rankingColumns,'sort');
        requireValue(rest.length === 0 && (order === undefined || order === 'asc' || order === 'desc'), 'invalid_sort', '排行排序方向无效。');
        const direction = order || 'desc';
        const limit = Number(query.limit || 25);
        requireValue(Number.isSafeInteger(limit) && limit>=1 && limit<=100,'invalid_pagination','每页应为 1 至 100 行。');
        const fingerprint = createHash('sha256').update(JSON.stringify([actor.id,actor.role,filter,direction === 'asc' ? sort + ':asc' : sort,limit])).digest('hex').slice(0,32);
        let offset=0,previous='';
        if (query.cursor) {
            const match = /^([0-9a-f]{32}):([0-9a-f]{32}):([1-9]\d{0,8})$/.exec(query.cursor);
            requireValue(match && match[1]===fingerprint,'invalid_pagination','筛选或身份已变化，请刷新排行。');
            previous=match[2]; offset=Number(match[3]);
        }
        const result = await repo.userRanking(filter,sort,limit,offset,direction);
        requireValue(!previous || previous===result.fingerprint,'statistics_changed','排行已更新，请从第一页重新查看。','conflict');
        return {...meta,items:result.items,ready:result.ready,total:result.total,next_cursor:result.more?fingerprint+':'+result.fingerprint+':'+(offset+limit):null};
    }
    const model = await repo.modelSummary(filter);
    if (path==='/data-statistics/trends') {
        requireValue((!query.metric || ['total_tokens','request_count','input_tokens','output_tokens'].includes(query.metric))
            && (!query.grain || query.grain==='day'),'invalid_field','仅支持按日查询模型用量趋势。');
        return {...meta,trend:model.trend};
    }
    if (path==='/model-usage/summary') return {...meta,...model};
    const content = await repo.contentSummary(filter);
    return {...meta,...model,content};
}
