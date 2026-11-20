import type { AssembleInput, CompressionOptions } from '../ports/context.js';
import type { TurnContext } from './types.js';
import { BusinessError } from '../rules.js';
import { assemble, compressionPlan } from './planner.js';
import { contextPolicy, CHAT_INPUT_LIMIT } from './policy.js';
// The next input does not exist yet. Reserve the allowed text length for
// planning only; this placeholder is never part of the summary material.
export function automaticSummaryContext<T extends AssembleInput>(data: T) {
    const limit = Math.min(CHAT_INPUT_LIMIT, contextPolicy(data.conversation as Parameters<typeof contextPolicy>[0]).maxInput ?? CHAT_INPUT_LIMIT);
    return { ...data, input: '预'.repeat(limit), profileInput: '' };
}
export function shouldSummarizeAfterTurn(data: TurnContext, budget: CompressionOptions, answerInput: {
    transcript?: string;
    text: string;
} | null) {
    const answer = answerInput!;
    const next = automaticSummaryContext({ ...data,
        state: data.variableOutput?.state || data.state,
        messages: [...data.messages,
            { seq: data.conversation.next_seq, role: 'user', content: answer.transcript || data.input },
            { seq: data.conversation.next_seq + 1, role: 'assistant', content: answer.text },
        ],
    });
    try {
        const plan = compressionPlan(assemble({ ...next, forSummary: true }), budget);
        const measure = budget.measure || (value => value.length);
        // Do not spend a model request when all material is retained verbatim or
        // when the existing summary already fits its allocation.
        // Legacy character-count/last-N rules still apply before an answer and at
        // idle close. Only ratio pressure starts immediate background work.
        return plan.ratio_exceeded && (!!plan.through || !!next.summary &&
            measure(next.summary.text || '') > plan.summary_budget!);
    }
    catch (error) {
        // A hypothetical full next input may not fit a large fixed card. That
        // must not roll back the answer we just generated with a smaller input.
        if (error instanceof BusinessError && error.code === 'context_length_exceeded')
            return false;
        throw error;
    }
}
