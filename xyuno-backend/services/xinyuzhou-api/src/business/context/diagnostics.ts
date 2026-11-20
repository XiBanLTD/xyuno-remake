import { contextPolicy } from './policy.js';
import { BusinessError } from '../rules.js';
import type { AssembleInput, AssembledContext, ContextMessage, CompressionOptions, CompressionPlan } from '../ports/context.js';
import type { Conversation, ConversationBudget, ConversationMemory, ConversationSummary, ConversationState } from '../ports/conversations.js';
import type { ResourceAccount } from '../ports/resources.js';
import type { DiagnosticsRepository, DiagnosticsAlgorithms, DiagnosticsBudget } from '../ports/context-diagnostics.js';
export type { DiagnosticsRepository, DiagnosticsAlgorithms, DiagnosticsBudget } from '../ports/context-diagnostics.js';
export const HISTORY_BATCH = 200;
export async function contextHistory<T extends ContextMessage>(repository: {
    history(id: string, after: number, before: number, limit: number): Promise<T[]>;
}, conversation: {
    id: string;
}, summary: {
    covered_through_seq: number;
} | undefined | null, before = 2147483647) { const rows = await repository.history(conversation.id, summary?.covered_through_seq || 0, before, HISTORY_BATCH + 1); return { messages: rows.slice(0, HISTORY_BATCH), hasMore: rows.length > HISTORY_BATCH }; }
export async function inspectHistory(repository: DiagnosticsRepository, algorithms: Pick<DiagnosticsAlgorithms, 'assemble'>, data: AssembleInput & {
    conversation: Conversation;
}) {
    let page = await contextHistory(repository, data.conversation, data.summary);
    let count = 0, recent = 0, serialized = 0, summaryCharacters = 0, context: AssembledContext, tail: ContextMessage[] = [];
    const measure = data.measure || ((value: string) => value.length), frame = data.unit === 'estimated_tokens' ? 32 : 0;
    const width = (messages: ContextMessage[]) => messages.reduce((sum, m) => sum + measure(JSON.stringify({ role: m.role === 'narrator' ? 'assistant' : m.role, content: m.content })) + 1 + frame, 0);
    for (;;) {
        context = algorithms.assemble({ ...data, messages: page.messages, forSummary: true });
        summaryCharacters += context.summaryCharacters;
        count += context.effective.length;
        recent += Number(context.accounting.recent);
        serialized += width(context.effective);
        tail = [...tail, ...context.effective].slice(-HISTORY_BATCH);
        if (!page.hasMore)
            break;
        page = await contextHistory(repository, data.conversation, { covered_through_seq: page.messages.at(-1)!.seq });
    }
    if (contextPolicy(data.conversation).recentMessages !== undefined) {
        context = algorithms.assemble({ ...data, messages: tail });
        context.summaryCharacters = summaryCharacters;
        context.unsummarizedCount = count;
        return { context, count: context.effective.length };
    }
    context = algorithms.assemble({ ...data, messages: tail, forSummary: true });
    context.unsummarizedCount = count;
    context.summaryCharacters = summaryCharacters;
    context.accounting.total = Number(context.accounting.total) + recent - Number(context.accounting.recent);
    context.accounting.wire = Number(context.accounting.wire) + serialized - width(context.effective);
    context.accounting.recent = recent;
    return { context, count };
}
export class ConversationDiagnostics {
    constructor(private readonly repository: DiagnosticsRepository, private readonly algorithms: DiagnosticsAlgorithms, private readonly executor: DiagnosticsBudget) { }
    async inspect(account: ResourceAccount, conversation: Conversation) {
        const budget = await this.executor.budget(account, conversation.configuration_id, AbortSignal.timeout(10000), conversation.model);
        const { context, count: historyCount } = await inspectHistory(this.repository, this.algorithms, { conversation, applicationCharacters: budget.applicationCharacters, measure: budget.measure, unit: budget.unit, contextBudget: budget.budget, promptBudget: budget.promptBudget, inputBudget: budget.inputBudget, memories: await this.repository.memories(conversation.id), profile: account.profile_settings.injection_enabled ? await this.repository.profile(account.id) : [], summary: await this.repository.summary(conversation.id), state: this.algorithms.inferenceState(await this.repository.state(conversation.id)) });
        let plan;
        try {
            plan = this.algorithms.compressionPlan(context, budget);
        }
        catch (error) {
            if (!(error instanceof BusinessError))
                throw error;
            plan = { required: true, error: error.code };
        }
        return { accounting: context.accounting, context_policy: context.contextPolicy, history_messages: historyCount, profile_selection: context.profileSelection, limits: { total: budget.budget, prompt: budget.promptBudget, input: budget.inputBudget, unit: budget.unit || 'utf16' }, application_accounting: 'included', compression: plan, revision: conversation.revision };
    }
}
