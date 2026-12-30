import type { ProductQuery } from '../../business/ports/product-query.js';
export function productQuery(query: URLSearchParams): ProductQuery {
    const result: ProductQuery = {};
    for (const key of ['limit', 'cursor', 'q', 'author_id', 'following', 'after', 'before', 'category', 'parent', 'focus', 'view'] as const) {
        const value = query.get(key);
        if (value !== null)
            result[key] = value;
    }
    return result;
}
