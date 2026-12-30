import type { ContextData, Budget, ModelRequest, ModelResult, State, JobConversation, Summary } from './jobs.js';
import type { ContextPolicy } from '../context/policy.js';
export interface ContextMessage {
    id?: string;
    seq: number;
    role: string;
    content: string;
}
export interface JobsAssemblyInput {
    conversation: JobConversation;
    memories?: unknown[];
    blocks?: string[];
    profile?: unknown[];
    summary?: {
        text: string;
        covered_through_seq: number;
    } | null;
    messages?: ContextMessage[];
    state?: State;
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
export interface JobsAssembly {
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
    accounting: import('./context.js').AssembledContext['accounting'];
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
export interface JobsCompressionPlan {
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
export interface JobsAlgorithms {
    inferenceState(row: {
        data: State;
        invalidated?: boolean;
    } | undefined): State;
    assemble(input: JobsAssemblyInput): JobsAssembly;
    compressionPlan(context: JobsAssembly, budget: Budget & {
        force?: boolean;
    }): JobsCompressionPlan;
    requestAccounting(messages: {
        role: string;
        content: string;
    }[], budget: Budget): {
        total: number;
        prompt: number;
        input: number;
    };
    requestFits(messages: {
        role: string;
        content: string;
    }[], budget: Budget): boolean;
    summaryRequest(model: string, summary: string, material: string, offset: number, limit: number, budget: Budget, correction?: string): {
        request: ModelRequest;
        end: number;
    };
    summaryText(value: string, limit: number, measure: (value: string) => number): string;
    summaryRepairRequest(request: ModelRequest, text: string, limit: number, attempt: number, budget: Budget, correction?: string): ModelRequest;
    automaticSummaryContext(data: ContextData): ContextData;
    shouldSummarizeAfterTurn(data: ContextData, budget: Budget, answer: ModelResult | null): boolean;
    innerOsRequest(request: {
        messages: {
            role: string;
            content: string;
        }[];
    }, target: string, budget: Budget, model: string, correction?: string): {
        request: ModelRequest;
    };
    innerOsDecision(text: string, requestId: string, strict: boolean): {
        text: string;
        reason: string;
    };
}
