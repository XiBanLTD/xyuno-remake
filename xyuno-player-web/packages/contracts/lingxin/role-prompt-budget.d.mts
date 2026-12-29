export interface LingxinRoleTemplate {
  intro: string;
  outro: string;
  regenerationPrompt?: string;
  stateUpdatePrompt?: string;
  sceneReviewPrompt?: string;
  texts?: Record<string, string>;
  layers?: { after: 'intro' | 'task' | 'work' | 'protocol'; content: string }[];
  compressionPolicy?: import('../runtime/context-policy.mjs').CompressionPolicy;
}
export const DEFAULT_LINGXIN_TEMPLATE: Readonly<LingxinRoleTemplate>;
export const LINGXIN_ROLE_LIMIT: 5000;
export function freeRoleWarning(work: object): boolean;
export function lingxinTemplateError(template: unknown): string;
export type LingxinRoleField = [label: string, value: string, prefix: string];
export function appendLingxinReplyLength(prompt: string, mode?: { enabled: boolean }, limit?: number): string;
export function lingxinRoleFields(work: object): LingxinRoleField[];
export function renderLingxinRole(work?: object, options?: {template?: LingxinRoleTemplate; mode?: 'text' | 'voice'; pureChat?: object; innerOs?: boolean; fields?: LingxinRoleField[]; variableText?: string; variableSize?: number; limit?: number}): {
  text: string; used: number; fullUsed: number; templateUsed: number; limit: number;
  settingUsed: number; settingFull: number; openingText: string; playerFields: Record<string, string>;
  lastField: string; clippedField: string; omittedFields: string[];
};
