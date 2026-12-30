import type { LabelPrompts } from '@xinyuzhou/contracts/guardrail-prompts';
export type { LabelPrompts };
/** Batch 6 (C3, H6): the operator's prompts for the labels a passing input check names. One configuration at a time, saved as a new revision. */
export interface LabelPromptRepository {
    /** The configuration in force, or the empty one at revision 0. */
    current(): Promise<LabelPrompts>;
    /** Serialises writers, then returns the configuration in force. */
    lock(): Promise<LabelPrompts>;
    save(row: Omit<LabelPrompts, 'revision'> & { revision: number; actor: string }): Promise<void>;
}
