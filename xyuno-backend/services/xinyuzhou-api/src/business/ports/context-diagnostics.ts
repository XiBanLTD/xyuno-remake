import type { AssembleInput, AssembledContext, ContextMessage, CompressionOptions, CompressionPlan } from './context.js';
import type { ConversationMemory, ConversationSummary, ConversationState, ConversationBudget } from './conversations.js';
import type { ResourceAccount } from './resources.js';
export interface DiagnosticsRepository {
    memories(id: string): Promise<ConversationMemory[]>;
    profile(accountId: string): Promise<unknown[]>;
    summary(id: string): Promise<ConversationSummary | undefined>;
    state(id: string): Promise<Pick<ConversationState, 'data' | 'invalidated'> | undefined>;
    history(id: string, after: number, before: number, limit: number): Promise<ContextMessage[]>;
}
export interface DiagnosticsAlgorithms {
    assemble(input: AssembleInput): AssembledContext;
    compressionPlan(context: AssembledContext, budget: CompressionOptions): CompressionPlan;
    inferenceState(state: Pick<ConversationState, 'data' | 'invalidated'> | undefined): Record<string, unknown>;
}
export interface DiagnosticsBudget {
    budget(account: ResourceAccount, configuration: string, signal: AbortSignal, model: string): Promise<ConversationBudget>;
}
