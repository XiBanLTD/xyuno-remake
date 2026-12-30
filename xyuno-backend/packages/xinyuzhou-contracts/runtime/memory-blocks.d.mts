export interface MemoryMessage { seq: number; role: string; content?: string }
export interface MemoryBlock { id?: string; kind: 'short' | 'long'; from_seq: number; through_seq: number; status: 'ok' | 'skipped'; text: string }
export const SHORT_LIMIT: number;
export const LONG_LIMIT: number;
export const DEFAULT_MEMORY_TEMPLATES: Readonly<{ short: string; long: string }>;
export function memoryLimit(kind: 'short' | 'long'): number;
export function nextShortRange(messages: MemoryMessage[], blocks: Pick<MemoryBlock, 'from_seq' | 'through_seq'>[], interval: number): { from_seq: number; through_seq: number; turns: number } | null;
export function longSources<T extends Pick<MemoryBlock, 'kind' | 'from_seq' | 'through_seq' | 'status'>>(blocks: T[]): T[];
export function selectBlocks<T extends MemoryBlock>(blocks: T[], options: { after?: number; before?: number; allowance: number; measure?: (value: string) => number }): T[];
