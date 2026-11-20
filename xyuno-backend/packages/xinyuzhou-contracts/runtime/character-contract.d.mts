import type { RoleCard } from '../src/types';
export const CHARACTER_REPLY_STYLE: string;
export const CHARACTER_EXTRA_FIELDS: readonly string[];
export function characterNameOf(value?: any): string;
export function compileDisplayPattern(pattern: string, flags?: string): RegExp;
export function validateCharacterExtras<T>(content: T): T;
export function applyDisplayRules(text?: string, rules?: RoleCard['displayRules']): string;
export function parseDisplayRules(source: string): NonNullable<RoleCard['displayRules']>;
export function characterExtensionsPrompt(content?: any, options?: { playerDefault?: boolean; currentPacing?: boolean; pureChat?: unknown }): string;
