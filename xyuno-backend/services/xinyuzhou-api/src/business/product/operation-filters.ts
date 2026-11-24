import {operationColumnFilters} from '@xinyuzhou/contracts/operation-sort';
import {createHash} from 'node:crypto';
import {requireValue, text} from '../rules.js';

const statuses: Record<string, readonly string[]> = {
    reviews: ['pending','approved','rejected','cancelled'],
    publications: ['published','withdrawn'],
    creators: ['pending','approved','rejected'],
    tickets: ['open','answered','closed'],
    reports: ['open','resolved'],
    participations: ['pending','approved','rejected'],
    earnings: ['ready','pending','settled','cancelled'],
    withdrawals: ['pending','completed','rejected'],
};

export function selected(raw: string, allowed: readonly string[], key: string) {
    if (raw === 'all') return '';
    const requested = text(raw,key,150,true).split(',');
    requireValue(requested.every(value => allowed.includes(value)), 'invalid_filter', '筛选值无效。');
    return allowed.filter(value => requested.includes(value)).join(',');
}

export function operationFilters(resource: string, query: Readonly<Record<string,string|null>>) {
    const facets:Record<string,string> = {};
    for (const [field, options] of Object.entries(operationColumnFilters[resource] ?? {})) {
        const raw = query['filter_'+field];
        if(raw != null) facets[field] = selected(raw,options.map(([value])=>value),field);
    }
    const multi = query.statuses != null || query.visibilities != null;
    const legacyStatus = query.status ?? '';
    let status = legacyStatus;
    let visibility = '';
    if (multi) {
        requireValue(Object.hasOwn(statuses, resource), 'invalid_filter', '列表不支持此筛选。');
        requireValue(query.statuses == null || !legacyStatus, 'invalid_filter', '状态筛选参数重复。');
        if (query.statuses != null) status = selected(query.statuses,statuses[resource],'statuses');
        if (query.visibilities != null) {
            requireValue(resource === 'reviews', 'invalid_filter', '列表不支持可见范围筛选。');
            visibility = selected(query.visibilities,['public','unlisted'],'visibilities');
        }
    }
    // Existing single-status clients retain their cursor format. Opt-in facet cursors bind the whole selection.
    const hasFacets = Object.keys(facets).length > 0;
    const scope = [resource,status,visibility,query.q ?? '',query.sort ?? '',...(hasFacets ? [facets] : [])];
    const signature = multi || hasFacets ? 'f.' + createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0,24) + '.' : '';
    const incoming = query.cursor ?? '';
    const supportsFacets = Object.hasOwn(statuses,resource) || Object.hasOwn(operationColumnFilters,resource);
    if (incoming && (signature || (supportsFacets && /^f\.[0-9a-f]{24}\./.test(incoming)))) {
        requireValue(!!signature && incoming.startsWith(signature) && incoming.length > signature.length, 'invalid_pagination', '分页标识与筛选条件不匹配。');
    }
    return {status,visibility,facets,cursor:incoming.slice(signature.length), next:(cursor:string|null) => cursor && signature + cursor};
}
