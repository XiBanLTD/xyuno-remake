export interface LingxinRoleTemplate {
  intro: string;
  outro: string;
  texts?: Record<string, string>;
  layers?: { after: 'intro' | 'task' | 'work' | 'protocol'; content: string }[];
  compressionPolicy?: import('./context-policy.mjs').CompressionPolicy;
}
export const DEFAULT_LINGXIN_TEMPLATE: Readonly<LingxinRoleTemplate>;
export const LINGXIN_ROLE_LIMIT: 5000;
export function lingxinTemplateError(template: unknown): string;
export type LingxinRoleField = [label: string, value: string, prefix: string];
export function appendLingxinReplyLength(prompt: string, mode?: { enabled: boolean }, limit?: number): string;
export function lingxinRoleFields(work: object): LingxinRoleField[];
export function renderLingxinRole(work?: object, options?: {template?: LingxinRoleTemplate; mode?: 'text' | 'voice'; pureChat?: object; innerOs?: boolean; fields?: LingxinRoleField[]; limit?: number}): {
  text: string; used: number; fullUsed: number; templateUsed: number; limit: number;
  lastField: string; clippedField: string; omittedFields: string[];
};
