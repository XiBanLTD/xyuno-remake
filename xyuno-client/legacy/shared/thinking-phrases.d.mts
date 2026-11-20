export const DEFAULT_THINKING_PHRASES: readonly string[];
export const THINKING_PHRASES_INSTRUCTION: string;
export function validThinkingPhrases(value: unknown): value is string[];
export function thinkingPhrases(value?: unknown): string[];
export function shuffleThinkingPhrases(value?: unknown, previous?: string, random?: () => number): string[];
