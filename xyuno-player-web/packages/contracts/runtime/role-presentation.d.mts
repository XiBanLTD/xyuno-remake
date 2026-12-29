import type { PresentationAssets } from './presentation-runtime.mjs';
export interface RolePresentation {
  version?: 2;
  runtime?: 'isolated';
  shell?: 'none' | 'panel';
  before?: string;
  after?: string;
  showcase?: string;
  bodyCode?: string;
  openingHtml?: string;
  lumeowDialogue?: boolean;
  xmlDisplayRules?: {findRegex:string; replaceString:string}[];
  css?: string;
}
export const PRESENTATION_HTML_LIMIT: 12000;
export const PRESENTATION_CSS_LIMIT: 16000;
export const PRESENTATION_TOTAL_LIMIT: 40000;
export const PRESENTATION_ASSET_ID: RegExp;
export interface PresentationVariable {
  label?: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'list' | 'rating';
  default?: string | number | boolean | Array<string | number | boolean> | { v: number; band: string };
  description?: string;
  min?: number;
  max?: number;
  enum?: Array<string | number | boolean>;
  mutable?: boolean;
}
export type PresentationVariables = Record<string, PresentationVariable>;
export interface PresentationDiagnostic {
  level: 'error' | 'warning';
  code: string;
  path: string;
  message: string;
}
export interface PresentationInspection {
  valid: boolean;
  presentation: RolePresentation & Required<Pick<RolePresentation, 'before' | 'after' | 'showcase' | 'css'>>;
  diagnostics: PresentationDiagnostic[];
  assetIds: string[];
}
export function inspectPresentation(
  presentation?: unknown,
  variables?: unknown,
): PresentationInspection;
export function hasPresentation(presentation?: unknown): boolean;
export function presentationAssetIds(presentation?: unknown): string[];
export const extractPresentationAssetIds: typeof presentationAssetIds;
export function presentationInitialValues(
  variables?: unknown,
): Record<string, NonNullable<PresentationVariable['default']>>;
export interface RenderPresentationOptions {
  islandEntries?: [string, string][];
  workId?: string;
  externalResources?: boolean;
  nonce?: string;
  channel?: string;
  messageRole?: 'user' | 'assistant';
  presentation?: RolePresentation;
  agentPanels?: { before: string; after: string };
  variables?: PresentationVariables;
  values?: Record<string, unknown>;
  character?: string;
  multiCharacter?: boolean;
  text?: string;
  opening?: boolean;
  showcase?: boolean;
  before?: boolean;
  after?: boolean;
  pureChat?: { enabled?: boolean; supplementalDescription?: boolean; beforeStatus?: boolean; afterStatus?: boolean };
  styles?: boolean;
  dark?: boolean;
  theme?: 'light' | 'dark';
  fontSize?: number;
  assetUrls?: Record<string, string>;
  avatarAssetId?: string;
  assets?: PresentationAssets;
  unavailableLabel?: string;
  colors?: Partial<Record<'ink' | 'muted' | 'accent' | 'soft' | 'surface' | 'line', string>>;
  typography?: 'serif' | 'sans';
}
export function renderPresentation(options?: RenderPresentationOptions): {
  inlineIsland?: boolean;
  document: string;
  diagnostics: PresentationDiagnostic[];
  valid: boolean;
};
export function renderPresentation(options: RenderPresentationOptions & {showcase:false; messageRole:'assistant'}, replyBodyOnly:true): string;
export { compileAuthorCss } from './xyuno-author-css.mjs';

export function replyAuthorCss(source: string): string;
