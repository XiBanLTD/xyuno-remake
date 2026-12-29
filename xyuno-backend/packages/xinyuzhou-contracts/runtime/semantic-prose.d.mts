export interface ProseNode { kind: 'text'|'strong'|'paragraph'|'message'|'narration'|'scene'|'emphasize'|'status'|'image'|'element'; tag?: string; open?: boolean; text?: string; speaker?: string; dialogue?: boolean; assetId?: string; src?: string; alt?: string; children?: ProseNode[]; }
export interface ProseOptions { semantic?: boolean; unavailableLabel?: string; assetUrls?: Record<string,string>; messageTag?: 'div' | 'message'; opening?: boolean; protagonist?: { name: string; url?: string; assetId?: string }; forceAvatar?: boolean; }
export function openingProse(text?: string): string;
export function parseProse(text: string, options?: ProseOptions): ProseNode[];
export function renderProse(text: string, options?: ProseOptions): string;
export function plainProse(text: string): string;
export function proseAssetIds(text: string): string[];
export const semanticAssetIds: typeof proseAssetIds;
export function imageManifest(sources: Iterable<string>, limit?: number): Array<{assetId:string;alt:string}>;
export function filterSemanticImages(text: string, allowedIds: Iterable<string>): {text:string; removedIds:string[]};
export const SEMANTIC_PROSE_CSS: string;
export const semanticStyles: string;

export function isProtagonistSpeaker(value?: string, protagonist?: string): boolean;
export function renderNamedBlock(tag: 'charname' | 'think', body: string, label?: string): string;
export function semanticClass(tag: string, pureChat?: boolean): string;
export function messageSpeaker(node: { tagName?: string; attrs?: { name: string; value: string }[] }, options?: { character?: string; protagonist?: { name?: string }; multiCharacter?: boolean }): string;
export function isPlainOpening(text: string): boolean;
