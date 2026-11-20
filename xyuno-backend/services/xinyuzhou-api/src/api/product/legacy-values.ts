import * as values from '../../business/product/values.js';
import { legacyResult } from '../failures.js';
export { id, json } from '../../business/product/values.js';
export { BusinessError, fields, text, requireValue } from '../errors.js';
export const positive = (value: unknown, name?: string, max?: number) => legacyResult(() => values.positive(value, name, max));
export const nonnegative = (value: unknown, name?: string, max?: number) => legacyResult(() => values.nonnegative(value, name, max));
export const bool = (value: unknown, name: string) => legacyResult(() => values.bool(value, name));
export const enumValue = <T>(value: unknown, allowed: readonly T[], name: string) => legacyResult(() => values.enumValue(value, allowed, name));
export const pagination = (search: {
    get(name: string): string | null;
}) => legacyResult(() => values.pagination(search));
export const page = values.page;
export const list = values.list;
export const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
