import type { ContextSnapshot, StoryState } from './types.js';
import { requireValue } from '../rules.js';
// A chapter is selected within the immutable conversation work snapshot.
// Missing selection keeps older conversations usable at their first chapter.
export function chapterSelection(snapshot: ContextSnapshot, stateInput: unknown = {}) {
    const state = stateInput as StoryState;
    const chapters = snapshot.kind === 'story' ? snapshot.content?.chapters || [] : [];
    if (Object.hasOwn(state, 'chapter_index'))
        requireValue(Number.isSafeInteger(state.chapter_index) &&
            (state.chapter_index as number) >= 0 &&
            (state.chapter_index as number) < chapters.length, 'invalid_chapter', '请选择本会话目录中的有效章节。');
    if (!chapters.length)
        return null;
    const index = (state.chapter_index ?? 0) as number;
    return { index, chapter: chapters[index], total: chapters.length };
}
// Selected chapter is an explicit user setting, unlike derived plot facts.
// Rewriting a reply invalidates the latter, but does not silently jump chapters.
export function inferenceState(row: {
    data: StoryState;
    invalidated?: boolean;
} | null | undefined) {
    if (!row)
        return {};
    if (!row.invalidated) {
        const data = structuredClone(row.data || {});
        delete data.inner_os;
        // Player avatar/name are presentation metadata, never gameplay state.
        delete data.persona;
        return data;
    }
    return {
        ...(Object.hasOwn(row.data, 'chapter_index') ? { chapter_index: row.data.chapter_index } : {}),
        // A rewritten reply cannot erase a checklist written by the player.
        ...(Array.isArray(row.data?.todos) ? { todos: structuredClone(row.data.todos) } : {}),
    };
}
