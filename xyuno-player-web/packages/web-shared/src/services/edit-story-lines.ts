import { storiesOf, storyFromRoot, storyFieldsOf } from '../../../contracts/runtime/story-lines.mjs';
import type { RoleCard } from '../../../contracts/types';
export function editedStories(role: RoleCard) {
  const lines = storiesOf(role);
  const active = role.editingStoryId || lines[0].id;
  return lines.map(line => line.id === active ? storyFromRoot(role,active) : line);
}
export function activateStory(role: RoleCard, lines: NonNullable<RoleCard['stories']>, index: number) {
  const line = lines[index];
  const fields = storyFieldsOf(line);
  const opening = fields.presentation?.openingHtml ?? line.opening;
  if (fields.presentation) delete fields.presentation.openingHtml;
  Object.assign(role,fields,{opening:opening || '', backgroundImageId:line.backgroundImageId || '',
    postHistoryInstruction:line.postHistoryInstruction ?? '',
    plotRules:line.plotRules || '', outputRules:line.outputRules || '', replyStyle:line.replyStyle || '', before:line.presentation?.statusSource?.before || '',
    after:line.presentation?.statusSource?.after || '', stories:lines, editingStoryId:line.id});
}
