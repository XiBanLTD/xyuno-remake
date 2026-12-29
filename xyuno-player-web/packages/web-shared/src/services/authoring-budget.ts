import type { RoleCard } from '../../../contracts/types';
import { authorLimit, authorUnits } from '../../../contracts/runtime/story-lines.mjs';
export {fieldUsage, primaryPersona} from '../../../contracts/runtime/story-lines.mjs';
export {authorSaveLimit} from '../../../contracts/runtime/story-lines.mjs';

export type RoleTemplate = { intro: string; outro: string };
export const AUTHOR_TOKEN_LIMIT = authorLimit;

export function authoringBudget(card: RoleCard, quick = false) {
  return { contentUsed: authorUnits(card,quick), limit: AUTHOR_TOKEN_LIMIT };
}
export type AuthoringBudgetResult = ReturnType<typeof authoringBudget>;
