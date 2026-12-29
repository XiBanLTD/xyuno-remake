export const ISOLATED_HTML_LIMIT: number;
export const ISOLATED_CSS_LIMIT: number;
export const ISOLATED_TOTAL_LIMIT: number;
export function supportsIsolatedTag(tag: string): boolean;
export function stripCodeFence(source: string): string;
export function presentationImageUrl(url: string, externalResources?: boolean): string;
export interface PresentationAssets {
  cover?: string;
  avatar?: string;
  playerAvatar?: string;
}
export function presentationAssetVariables(assets?: PresentationAssets): { style: string; origins: string[] };
