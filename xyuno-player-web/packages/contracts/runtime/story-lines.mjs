import { openingForModel } from './opening-layout.mjs';
import { statusPromptRule } from './status-bar-rules.mjs';
import { authoredOutputRules } from './imported-status-contract.mjs';

const storyFields = ['opening', 'backgroundImageId', 'outputRules', 'plotRules', 'postHistoryInstruction', 'replyStyle'];
export const storyKeys = ['id', 'title', 'intro', ...storyFields, 'presentation'];
export function storyFromRoot(content, id = 'legacy') {
  const story = { id, title: content.storyTitle ?? '世界线1', intro: content.storyIntro ?? content.introduction ?? '' };
  for (const key of storyFields) if (content[key] !== undefined) story[key] = content[key];
  if (content.presentation || content.before || content.after || content.statusBarMode) {
    story.presentation = { ...content.presentation };
    if (content.before || content.after || content.statusBarMode)
      story.presentation.statusSource = { before: content.before || '', after: content.after || '', unified: content.statusBarMode === 'unified' };
  }
  return story;
}
export function storiesOf(content) {
  return content.stories?.length ? content.stories : [storyFromRoot(content)];
}
export function storyFieldsOf(story) {
  const { statusSource, ...presentation } = story.presentation || {};
  return {
    storyTitle: story.title, storyIntro: story.intro,
    ...Object.fromEntries(storyFields.map(key => [key, story[key]])),
    presentation: Object.keys(presentation).length ? presentation : undefined,
    before: statusSource?.before, after: statusSource?.after,
    statusBarMode: statusSource?.unified ? 'unified' : undefined,
  };
}
export function selectedContent(content, story) {
  const { stories, ...common } = content;
  return Object.fromEntries(Object.entries({ ...common, ...storyFieldsOf(story) }).filter(([,value]) => value !== undefined));
}
export const authorLimit = 30000;
export const authorSaveLimit = 35000;
export const fieldUsage = value => (value ?? '').trim().length;
export const primaryPersona = role => [role.identity, role.personality].filter(Boolean).join('\n\n');
export function authorUnits(card, quick = false) {
  const leads = card.cardType === 'multi' && card.protagonists?.length ? card.protagonists : null;
  const cast = leads ? leads.flatMap(lead => [lead.name, lead.persona]) : [quick ? card.name : card.characterName, primaryPersona(card)];
  return [card.prompt, ...cast, ...(card.supportingRoles ?? []).flatMap(role => [role.name, role.description]),
    card.player?.name, card.player?.description, openingForModel(card.opening), statusPromptRule(card,'before'),
    statusPromptRule(card,'after'), authoredOutputRules(card), card.plotRules, card.postHistoryInstruction, card.replyStyle].reduce((sum,value) => sum + fieldUsage(value), 0);
}
