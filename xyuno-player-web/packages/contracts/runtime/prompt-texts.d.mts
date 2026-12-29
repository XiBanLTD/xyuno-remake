export const lingxinFormatText: string;
export const agentFormatText: string;
export const agentLayerTexts: Record<string, string>;
export function promptTextDefaults(agent?: boolean): Record<'writer' | 'format' | 'length' | 'pureLength', string>;
export function validPromptTexts(value: unknown): boolean;
