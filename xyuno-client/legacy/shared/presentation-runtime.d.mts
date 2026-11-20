export const ISOLATED_HTML_LIMIT: number;
export const ISOLATED_CSS_LIMIT: number;
export const ISOLATED_TOTAL_LIMIT: number;
export function stripCodeFence(source: string): string;
export interface PresentationAssets {
  cover?: string;
  avatar?: string;
  playerAvatar?: string;
}
export function presentationAssetVariables(assets?: PresentationAssets): { style: string; origins: string[] };
