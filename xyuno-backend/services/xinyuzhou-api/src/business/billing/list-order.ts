import { requireValue } from '../rules.js';
import { sortCursor } from '../list-sort.js';
import type { ListSort } from '../ports/list-sort.js';

const choices = {
    channel:['qwen','deepseek','lingxin','kimi','unknown'],
    status:['reserved','settled','released','pending_usage','pending_reconcile'],
    kind:['credit','debit','adjust','reserve','settle','release'],
};
export function billingSelection(raw:string|null|undefined,key:keyof typeof choices) {
    if (!raw) return '';
    const values=raw.split(',');
    requireValue(raw.length<=180 && values.every(value=>choices[key].includes(value)), 'invalid_field', key+'不支持该值。');
    return choices[key].filter(value=>values.includes(value)).join(',');
}

export const executionFields = { request_id:'text', created_at:'time', model:'text', channel:'text', status:'text', reserved:'number', charged:'number' } as const;
export const usageFields = { ...executionFields, user_name:'text', user_id:'text', tenant_id:'text', released:'number', prompt_tokens:'number', completion_tokens:'number' } as const;
export const ledgerFields = { created_at:'time', kind:'text', amount:'number', held_change:'number' } as const;

export function orderedPage<T extends Record<string,unknown>>(rows: T[], limit: number, order: ListSort) {
    const items = rows.slice(0,limit);
    const last = items.at(-1);
    return {
        items: items.map(({sort_value,sort_id,...item})=>item),
        next_cursor: rows.length > limit && last ? sortCursor(order,last.sort_value as string | null,String(last.sort_id ?? last.id)) : null,
    };
}
