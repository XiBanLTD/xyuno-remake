export const STYLE_PLACEMENT_MESSAGE: string;
export function inspect(source?: string): { valid: boolean; message: string; issues: Array<{ kind: string }> };
export function inspectAuthoringFields(content?: object): Array<{ field: string; message: string }>;
export function dynamicDeclarations(source: string): Array<{ property: string; value: string }> | null;
export function resolveDynamicStyle(source: string, values?: Record<string, unknown>): string;
export function statusPromptRule(content: object, field: 'before' | 'after'): string;
