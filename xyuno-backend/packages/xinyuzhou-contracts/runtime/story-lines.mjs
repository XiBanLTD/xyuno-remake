// A character card can hold several story lines. The first one is mirrored into
// the root fields, so readers that know nothing about lines see a normal card.
const storyFields = ['opening', 'backgroundImageId', 'outputRules', 'plotRules', 'postHistoryInstruction', 'replyStyle'];
export const storyKeys = ['id', 'title', 'intro', ...storyFields, 'presentation'];
export const STORY_LINE_LIMIT = 5;
export const STORY_TITLE_LIMIT = 15;
export const STORY_INTRO_LIMIT = 300;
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
