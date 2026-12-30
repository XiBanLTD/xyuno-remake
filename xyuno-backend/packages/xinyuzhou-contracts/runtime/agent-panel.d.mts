export const DEFAULT_PANEL_PROMPT: string;
export const PANEL_PROTOCOL_LINE: string;
export function panelEnabled(content: unknown, variableCount: number): boolean;
export function panelPatch(text: unknown): Record<string, unknown> | null;
