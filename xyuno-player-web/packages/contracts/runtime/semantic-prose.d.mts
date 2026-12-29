export interface ProseNode { kind: 'text'|'strong'|'paragraph'|'message'|'narration'|'scene'|'emphasize'|'status'|'charname'|'think'|'image'|'element'; tag?: string; open?: boolean; text?: string; speaker?: string; label?: string; dialogue?: boolean; assetId?: string; src?: string; alt?: string; children?: ProseNode[]; }
export interface ProseOptions { semantic?: boolean; unavailableLabel?: string; assetUrls?: Record<string,string>; messageTag?: 'div' | 'message'; opening?: boolean; character?: string; multiCharacter?: boolean; protagonist?: { name: string; url?: string; assetId?: string }; pureChat?: boolean; forceAvatar?: boolean; }
export function messageSpeaker(node: { tagName?: string; attrs?: { name: string; value: string }[] }, options?: ProseOptions): string;
export function showsProtagonistAvatar(speaker: string | undefined, protagonist?: ProseOptions['protagonist'], multiCharacter?: boolean): boolean;
export function semanticClass(tag: string, pureChat?: boolean): string;
export function openingProse(text?: string): string;
export function isPlainOpening(text: string): boolean;
export function parseProse(text: string, options?: ProseOptions): ProseNode[];
export function completedReplyProse(text: string): string;
export function renderProse(text: string, options?: ProseOptions): string;
export function renderNamedBlock(tag: 'charname'|'think', body: string, label?: string): string;
export function plainProse(text: string, options?: { imageDescriptions?: boolean; preserveMessages?: boolean }): string;
export function openingReference(content?: {opening?:string; presentation?:{lumeowDialogue?:boolean}}): string;
export function isSnapshotOpening(message: {seq:number;role:string;active?:boolean;request_id?:string|null;generation_request_id?:string|null;content:string}, content?: {opening?:string}): boolean;
export function proseAssetIds(text: string): string[];
export const semanticAssetIds: typeof proseAssetIds;
export function imageManifest(sources: Iterable<string>, limit?: number): Array<{assetId:string;alt:string}>;
export function filterSemanticImages(text: string, allowedIds: Iterable<string>): {text:string; removedIds:string[]};
export const SEMANTIC_PROSE_CSS: string;
export const semanticStyles: string;

export function isProtagonistSpeaker(value?: string, protagonist?: string): boolean;
