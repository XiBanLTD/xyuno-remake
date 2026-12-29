import { CHARACTER_EXTRA_FIELDS } from '../../../contracts/runtime/character-contract.mjs';
import type { RoleCard } from '../../../contracts/types';

const roleFields = [
  ...CHARACTER_EXTRA_FIELDS,
  'subtitle', 'introduction', 'tags', 'categories', 'cover', 'imageId',
  'prompt', 'identity', 'personality', 'scenario', 'opening', 'before', 'after',
  'presentation', 'configurationId', 'allowStories', 'variables', 'contextPolicy',
] as (keyof RoleCard)[];

/** The editor preview and the business API must see the same authored fields. */
export function roleContent(card: RoleCard) {
  return Object.fromEntries(roleFields.filter(key => card[key] !== undefined && (key !== 'protagonists' || card.cardType === 'multi')).map(key => [key, key === 'pureChat' ? { enabled: card.pureChat?.enabled === true } : card[key]]));
}
