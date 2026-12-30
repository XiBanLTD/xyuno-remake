import type { ContextPolicy } from '../context/policy.js';
export interface ContextMessage {
    active?: boolean;
    id?: string;
    seq: number;
    role: string;
    content: string;
}
export interface AssembleInput {
    conversation: unknown;
    memories?: unknown[];
    /** Texts of memory blocks that stand in for the messages they cover (batch 6, C4). */
    blocks?: string[];
    profile?: unknown[];
    summary?: {
        text: string;
        covered_through_seq: number;
    } | null;
    messages?: ContextMessage[];
    state?: Record<string, unknown>;
    input?: string;
    applicationCharacters?: number;
    measure?: (value: string) => number;
    unit?: string;
    contextBudget?: number;
    promptBudget?: number;
    inputBudget?: number;
    profileInput?: string;
    semanticOutput?: boolean;
    forSummary?: boolean;
}
export interface AssembledContext {
    innerOsSystem: string;
    contextPolicy: ContextPolicy;
    unsummarizedCount: number;
    summaryCharacters: number;
    messages: {
        role: string;
        content: string;
    }[];
    system: string;
    effective: ContextMessage[];
    accounting: Record<string, number | string> & {
        application: number;
        setting: number;
        persona: number;
        profile: number;
        memory: number;
        summary: number;
        recent: number;
        input: number;
        total: number;
        wire: number;
        unit: string;
    };
    measure: (value: string) => number;
    profileSelection: {
        method: string;
        query_source: string;
        budget: number;
        used: number;
        selected_ids: string[];
        confirmed_count: number;
        unit: string;
    };
}
export interface CompressionOptions {
    budget?: number;
    promptBudget?: number;
    inputBudget?: number;
    trigger?: number;
    target?: number;
    recentTurns?: number;
    contextPolicy?: unknown;
    force?: boolean;
    measure?: (value: string) => number;
    unit?: string;
    applicationCharacters?: number;
}
export interface CompressionPlan {
    required: boolean;
    ratio_exceeded: boolean;
    through: number | null;
    summary_budget?: number;
    summary_budget_limited?: boolean;
    retained_turns?: number;
    history_budget: number;
    target_history_characters: number;
    target_characters: number;
}
