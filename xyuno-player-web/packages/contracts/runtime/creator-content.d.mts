export interface OpeningPart { type: 'narration' | 'dialogue'; text: string; speaker?: string; nodes?: unknown[] }
export function creatorMaterials(input?: Record<string, any>, generated?: Record<string, any>): { place: string; tags: string[]; hooks: string[] };
export function validOpeningParts(parts: unknown): parts is OpeningPart[];
export function validPolishedOpening(parts: unknown): parts is OpeningPart[];
export function splitOpening(source?: string, name?: string): OpeningPart[];
export function prepareOpening(input?: Record<string, any>, generated?: unknown, options?: { idea?: boolean; polish?: boolean }): OpeningPart[];
export function renderOpening(parts: OpeningPart[], name?: string): string;
