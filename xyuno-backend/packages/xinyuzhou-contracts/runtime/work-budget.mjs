// Shared by the browser and business API. Lingxin counts UTF-16 code units,
// so emoji use two units and must not use Array.from/string iteration here.
// Product Token budget: one UTF-16 code unit is one budget unit. This is
// independent of provider tokenizer usage and billing.
export const CHARACTER_CARD_LIMIT = 8000;

export const CHARACTER_CARD_TEXT_FIELDS = Object.freeze([
  'identity',
  'personality',
  'scenario',
  'opening',
  'characterName',
  'storyTitle',
  'plotRules',
  'replyStyle',
  'outputRules',
]);

// Old cards may contain prompt rules and static markup in separate fields.
// Read both without counting identical copies twice; edits keep one source.
export function statusBarSource(content = {}, field = 'before') {
  if (content.statusBarMode === 'unified') return typeof content[field] === 'string' ? content[field] : '';
  if (content[field] && content.presentation?.[field] && content[field].includes(content.presentation[field])) return content[field];
  return [...new Set([content[field], content.presentation?.[field]].filter(value => typeof value === 'string' && value.trim()))].join('\n\n');
}
export function characterCardBreakdown(card = {}) {
  const content = card?.content && typeof card.content === 'object' ? card.content : (card || {});
  const result = {};
  const add = (key, value) => { if (typeof value === 'string') result[key] = value.length; };
  for (const field of CHARACTER_CARD_TEXT_FIELDS) add(field, content[field]);
  // Legacy presentation-only HTML never entered the model. Unified editing
  // explicitly persists its source in before/after; count that source once.
  for (const field of ['before', 'after']) add(field, content[field]);
  if (content.age !== undefined) add('age', String(content.age));
  for (const field of ['name', 'gender', 'description'])
    if (!(field === 'gender' && content.player?.[field] === 'unspecified')) add('player.' + field, content.player?.[field]);
  for (const [index, role] of (content.supportingRoles || []).entries()) {
    add('supportingRoles.' + index + '.name', role.name);
    add('supportingRoles.' + index + '.description', role.description);
    if (role.age !== undefined) add('supportingRoles.' + index + '.age', String(role.age));
  }
  for (const [index, command] of (content.commands || []).entries()) add('commands.' + index + '.text', command.text);
  if (content.variables && typeof content.variables === 'object' && !Array.isArray(content.variables) && Object.keys(content.variables).length)
    add('variables', JSON.stringify(content.variables));
  return result;
}
export function characterCardCharacters(card = {}) {
  return Object.values(characterCardBreakdown(card)).reduce((sum, length) => sum + length, 0);
}
