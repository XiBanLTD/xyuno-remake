import type { RoleCard } from '../types';
import { characterCardBreakdown } from '../../shared/work-budget.mjs';

// Author-entered content includes display copy. Keep the server's existing
// model-context budget intact; this preview is its superset, never a deduction.
export function authoringBreakdown(card: RoleCard): Record<string, number> {
  const rows: Record<string, number> = { ...characterCardBreakdown(card) };
  for (const field of ['name', 'subtitle', 'introduction', 'authorNote'] as const)
    if (typeof card[field] === 'string') rows[field] = card[field].length;
  return rows;
}
export function authoringCharacters(card: RoleCard) {
  return Object.values(authoringBreakdown(card)).reduce((total, count) => total + count, 0);
}
