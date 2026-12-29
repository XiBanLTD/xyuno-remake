export interface StoryLine {
  id: string; title: string; intro: string;
  opening?: string; backgroundImageId?: string; outputRules?: string; plotRules?: string; postHistoryInstruction?: string; replyStyle?: string;
  presentation?: Record<string, unknown> & { statusSource?: { before: string; after: string; unified: boolean } };
}
export const storyKeys: string[];
export const STORY_LINE_LIMIT: number;
export const STORY_TITLE_LIMIT: number;
export const STORY_INTRO_LIMIT: number;
export const authorLimit: 30000;
export const authorSaveLimit: 35000;
export function fieldUsage(value?: string): number;
export function primaryPersona(content: object): string;
export function authorUnits(content: object, quick?: boolean): number;
export function storyFromRoot(content: Record<string, any>, id?: string): StoryLine;
export function storiesOf(content: Record<string, any>): StoryLine[];
export function storyFieldsOf(story: StoryLine): Record<string, any>;
export function selectedContent(content: Record<string, any>, story: StoryLine): Record<string, any>;
