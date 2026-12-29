import type { AssembleInput } from '../ports/context.js';
export interface WireMessage {
    role: string;
    content: string;
    active?: boolean;
}
export interface RequestBudget {
    budget: number;
    promptBudget: number;
    inputBudget?: number;
    applicationCharacters?: number;
    measure?: (value: string) => number;
    unit?: string;
}
export interface StoryState extends Record<string, unknown> {
    variables?: Record<string, unknown>;
    chapter_index?: unknown;
    inner_os?: unknown;
    persona?: unknown;
    todos?: unknown;
}
export interface ContextSnapshot {
    kind?: string;
    name?: string;
    content?: ContextContent;
    context_policy?: unknown;
}
export interface ContextContent extends Record<string, unknown> {
    variables?: unknown;
    identity?: string;
    personality?: string;
    scenario?: string;
    before?: string;
    after?: string;
    prompt?: string;
    opening?: string;
    presentation?: {
        version?: number;
        before?: string;
        after?: string;
        showcase?: string;
    };
    cast?: ContextSnapshot[];
    chapters?: {
        id?: unknown;
        title?: unknown;
        text?: unknown;
    }[];
    player?: Record<string, unknown>;
    contextPolicy?: unknown;
}
export interface ContextConversation {
    next_seq: number;
    model?: string;
    work_snapshot: ContextSnapshot & {
        content: ContextContent;
    };
    persona_snapshot?: Record<string, unknown>;
    player_defaults?: Record<string, unknown>;
    chat_options?: unknown;
    context_policy?: unknown;
}
export interface ProfileFact {
    id: string;
    category: string;
    fact: string;
    status: string;
    updated_at?: unknown;
}
export interface TurnContext extends AssembleInput {
    conversation: {
        next_seq: number;
    };
    input: string;
    messages: NonNullable<AssembleInput['messages']>;
    variableOutput?: {
        state?: Record<string, unknown>;
    };
}
