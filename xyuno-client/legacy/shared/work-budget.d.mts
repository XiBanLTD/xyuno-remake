export const CHARACTER_CARD_LIMIT: 8000;
export const CHARACTER_CARD_TEXT_FIELDS: readonly string[];
export function characterCardCharacters(card?: unknown): number;
export function characterCardBreakdown(card?: unknown): Record<string, number>;
export function statusBarSource(content?: unknown, field?: 'before' | 'after'): string;
