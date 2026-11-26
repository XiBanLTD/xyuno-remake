export type PromptVariableSource = 'admin' | 'user_profile' | 'user_input';
export interface PromptSection { id: string; title: string; body: string; enabled: boolean; includeTitle: boolean; headingLevel: number }
export interface PromptVariable { id: string; name: string; label: string; group: string; description: string; type: 'text' | 'long_text' | 'number' | 'boolean' | 'text_list'; source: PromptVariableSource; required: boolean; defaultValue?: unknown; maxLength?: number; maxItems?: number }
export interface PromptContent { sections: PromptSection[]; variables: PromptVariable[]; configText: string }
export interface PromptIssue { path: string; message: string; severity: 'error' | 'warning' }
export type PromptValues = Partial<Record<PromptVariableSource, Record<string, unknown>>>;
export interface PromptRenderOptions { format: 'markdown' | 'xml'; mode: 'template' | 'filled'; values?: PromptValues }
export const rendererVersion: 'prompt-v1';
export function validatePromptStructure(content: unknown): PromptIssue[];
export function validatePrompt(content: PromptContent): PromptIssue[];
export function renderPrompt(content: PromptContent, options: PromptRenderOptions): { text: string; issues: PromptIssue[] };
export function diffPrompt(previous: PromptContent, next: PromptContent): { path: string; before: unknown; after: unknown }[];
