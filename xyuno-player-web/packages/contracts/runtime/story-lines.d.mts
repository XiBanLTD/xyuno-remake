export interface StoryLine {
  id: string; title: string; intro: string; opening?: string;
  backgroundImageId?: string; outputRules?: string; plotRules?: string; postHistoryInstruction?: string; replyStyle?: string;
  presentation?: Record<string, any>;
}
export const storyKeys: string[];
export const authorLimit: 30000;
export const authorSaveLimit: 35000;
export function fieldUsage(value?: string): number;
export function primaryPersona(content: object): string;
export function authorUnits(content: object, quick?: boolean): number;
export function storyFromRoot(content: object, id?: string): StoryLine;
export function storiesOf(content: object): StoryLine[];
export function storyFieldsOf(line: StoryLine): Record<string, any>;
export function selectedContent<T extends object>(content: T, line: StoryLine): T;
