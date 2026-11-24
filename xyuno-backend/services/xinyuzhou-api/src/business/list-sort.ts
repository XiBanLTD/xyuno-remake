import { BusinessError, requireValue } from './rules.js';

export type SortFields = Readonly<Record<string, 'text' | 'number' | 'time' | 'bool'>>;
export type ListSort = {
    scope: string; field: string; direction: 'asc' | 'desc';
    after: {value: string | null; id: string} | null;
};

export function readListSort(scope: string, raw: string | null | undefined, cursor: string, fields: SortFields): ListSort | undefined {
    if (!raw) {
        requireValue(!cursor.startsWith('s.'), 'invalid_pagination','分页标识与排序方式不匹配。');
        return;
    }
    const [field, direction, ...extra] = raw.split(':');
    requireValue(!extra.length && field && Object.hasOwn(fields, field) && (direction === 'asc' || direction === 'desc'),
        'invalid_sort', '排序字段或方向无效。');
    const order: ListSort = {scope, field, direction, after:null};
    if (!cursor) return order;
    requireValue(cursor.startsWith('s.') && cursor.length <= 8192, 'invalid_pagination', '分页标识过长。');
    let tuple: unknown;
    try { tuple = JSON.parse(Buffer.from(cursor.slice(2),'base64url').toString()); }
    catch { throw new BusinessError('invalid','invalid_pagination','分页标识无效。'); }
    requireValue(Array.isArray(tuple) && tuple.length === 4 && tuple[0] === scope && tuple[1] === raw,
        'invalid_pagination','分页标识与排序方式不匹配。');
    const [, , value, id] = tuple;
    requireValue(typeof id === 'string' && id.length > 0 && id.length <= 180 && !id.includes('\0') &&
        (value === null || (typeof value === 'string' && !value.includes('\0'))), 'invalid_pagination','分页标识无效。');
    const type = fields[field];
    requireValue(value === null || type === 'text' || (type === 'time' && Number.isFinite(Date.parse(value))) ||
        (type === 'number' && /^-?\d+(?:\.\d+)?$/.test(value)) || (type === 'bool' && ['true','false'].includes(value)),
        'invalid_pagination','分页标识的排序值无效。');
    order.after = {value,id};
    return order;
}

export function sortCursor(order: ListSort, value: string | null, id: string) {
    return 's.' + Buffer.from(JSON.stringify([order.scope,order.field+':'+order.direction,value,id])).toString('base64url');
}

export function sortedPage<T extends {id:string;sort_value?:string|null}>(rows:T[], limit:number, order?:ListSort) {
    const items = rows.slice(0,limit), last = items.at(-1);
    const next_cursor = rows.length > limit && last ? order ? sortCursor(order,last.sort_value!,last.id) : last.id : null;
    for (const item of items) delete item.sort_value;
    return {items,next_cursor};
}
