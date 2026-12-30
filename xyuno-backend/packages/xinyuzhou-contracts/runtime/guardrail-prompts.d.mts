export interface LabelPrompts { revision: number; general_prompt: string; prompts: Record<string, string>; intercept: Record<string, boolean> }
export const KNOWN_LABELS: readonly string[];
export const DEFAULT_INTERCEPT: ReadonlySet<string>;
export const PROMPT_LIMIT: number;
export const LABEL_LIMIT: number;
export function validLabel(label: unknown): label is string;
export function emptyLabelPrompts(): LabelPrompts;
export function checkLabelPrompts(input: unknown): { error: string; value?: undefined } | { value: Omit<LabelPrompts, 'revision'>; error?: undefined };
export function intercepts(config: Pick<LabelPrompts, 'intercept'>, label: string): boolean;
export function promptForLabels(config: Pick<LabelPrompts, 'general_prompt' | 'prompts' | 'intercept'> | null | undefined, labels: unknown): string;
