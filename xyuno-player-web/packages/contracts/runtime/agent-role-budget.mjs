import { authorUnits } from './story-lines.mjs';
import { defaultAgentConfig } from './agent-route-config.mjs';
import { AGENT_ROLE_LIMIT, fixedAgentRoleLength } from './agent-templates.mjs';
import { statusPromptRule } from './status-bar-rules.mjs';
import { characterNameOf, multiCastPrompt, protagonistFields } from './character-contract.mjs';
import { dialogueMode } from './pure-chat.mjs';
import { openingForModel } from './opening-layout.mjs';
import { openingReference } from './semantic-prose.mjs';
import { authoredOutputRules, statusSlots } from './imported-status-contract.mjs';
import { conversationInnerOsEnabled } from './inner-os.mjs';

const workKeys = ['identity', 'personality', 'scenario', 'replyStyle', 'outputRules', 'prompt',
  'variables', 'name', 'description', 'gender', 'age', 'plotRules', 'characterName', 'storyTitle'];
const pick = (source, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(source || {}, key))
  .map(key => [key, source[key]]));

export function modelStatusRules(content) {
  return Object.fromEntries(['before', 'after'].map(field => [field, statusPromptRule(content, field)])
    .filter(([, rule]) => rule));
}

export function modelWorkContent(content = {}, castMember = false) {
  const projected = { ...pick(content, workKeys),
    ...modelStatusRules(content) };
  if (projected.outputRules) projected.outputRules = authoredOutputRules(content);
  if (!castMember && typeof content.postHistoryInstruction === 'string' && content.postHistoryInstruction.trim())
    projected.postHistoryInstruction = content.postHistoryInstruction;
  if (castMember) delete projected.variables;
  if (content.player) projected.player = pick(content.player, ['name', 'gender', 'description']);
  if (Array.isArray(content.supportingRoles)) projected.supportingRoles = content.supportingRoles.map(role =>
    pick(role, role.description?.trim() ? ['name', 'age', 'description'] : ['name']));
  if (Array.isArray(content.chapters)) projected.chapters = content.chapters.map(chapter =>
    pick(chapter, ['title', 'text']));
  if (!castMember && Array.isArray(content.cast)) projected.cast = content.cast.map(role => ({
    ...pick(role, ['kind', 'name']), content: modelWorkContent(role?.content, true),
  }));
  return projected;
}

export { AGENT_ROLE_LIMIT, fixedAgentRoleLength };

export function projectAgentWork(work = {}, conversationOptions) {
  const content = work.content ?? work;
  const projected = modelWorkContent(protagonistFields(content));
  const slots = statusSlots(content);
  if (Object.keys(slots).length) projected.statusSlots = slots;
  const opening = openingReference({ ...content, opening: openingForModel(content.opening) });
  if (opening) projected.openingReference = opening;
  if (work.kind !== 'story') {
    if (conversationInnerOsEnabled({ content, chat_options: conversationOptions })) projected.innerOsEnabled = true;
    const cast = multiCastPrompt(content);
    if (cast) projected.multiCastRule = cast;
    const name = characterNameOf(work);
    if (name) projected.characterName = name;
    const active = dialogueMode(content, conversationOptions);
    projected.dialogueMode = { enabled: active.enabled, stageEnabled: active.stageEnabled };

  } else if (work.name && !projected.storyTitle) projected.storyTitle = work.name;
  return { ...(work.kind ? { kind: work.kind } : {}), ...(work.name ? { name: work.name } : {}), content: projected };
}

export function measureAgentRole(work, { template = defaultAgentConfig(), stream = false, conversationOptions } = {}) {
  const fullUsed = authorUnits(work.content || work);
  const templateUsed = fixedAgentRoleLength({ content: {} }, template, stream);
  return { fullUsed, used: fullUsed, limit: AGENT_ROLE_LIMIT, templateUsed };
}
