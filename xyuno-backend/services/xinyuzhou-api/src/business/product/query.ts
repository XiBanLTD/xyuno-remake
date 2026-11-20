import type { ProductQuery } from '../ports/product-query.js';
import { pagination as valuesPagination } from './values.js';
export function pagination(query: ProductQuery) { return valuesPagination({ get: key => key === 'limit' ? query.limit ?? null : key === 'cursor' ? query.cursor ?? null : null }); }
