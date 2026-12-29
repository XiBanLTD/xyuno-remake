export type MemoryKind = 'rolling' | 'short' | 'long';
export type MemoryPromptField = 'system' | 'task' | 'repairSystem' | 'repairTask';
export type MemoryPrompt = Record<MemoryPromptField, string> & { answerFit?:string };
export const MEMORY_TEMPLATES: Readonly<Record<MemoryKind, Readonly<MemoryPrompt>>>;
export const MEMORY_TEMPLATE_SLOTS: Readonly<Record<MemoryPromptField | 'answerFit', string[]>>;
