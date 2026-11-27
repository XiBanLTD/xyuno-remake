import { fields, requireValue } from '../rules.js';

export const cardFields = ['subtitle', 'introduction', 'tags', 'categories', 'cover', 'imageId', 'artwork', 'allowStories', 'identity', 'personality'];
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue => !!value && typeof value === 'object' && !Array.isArray(value);
export function directoryPreferences(preferences: ObjectValue = {}) {
    const library = object(preferences.library) ? preferences.library : {};
    const drafts = object(library.drafts) ? library.drafts : {};
    return { ...preferences, library: { ...library, drafts: Object.fromEntries(Object.entries(drafts).map(([key, value]) => {
        if (!/^(role|story|roleIdea|roleVariables|storyVersions):/.test(key)) return [key, value];
        const card = object(value) ? Object.fromEntries(['id', 'name', 'updatedAt', 'sourcePublicationId', ...cardFields].filter(field => Object.hasOwn(value, field)).map(field => [field, value[field]])) : {};
        return [key, { ...card, directory: true }];
    })) } };
}
export function selectedDrafts(preferences: ObjectValue, revision: unknown, keys: string[]) {
    requireValue(keys.length > 0 && keys.length <= 32 && keys.every(key => key.length <= 200), 'invalid_drafts', '草稿读取范围无效。');
    const library = object(preferences.library) ? preferences.library : {};
    const drafts = object(library.drafts) ? library.drafts : {};
    return { revision, drafts: Object.fromEntries(keys.filter(key => Object.hasOwn(drafts, key)).map(key => [key, drafts[key]])) };
}
export function mergeDraftChanges(preferences: unknown, previous: ObjectValue, changes: unknown) {
    fields(changes, ['set', 'remove']);
    requireValue(object(changes.set) && Array.isArray(changes.remove) && changes.remove.every(key => typeof key === 'string'), 'invalid_drafts', '草稿修改格式无效。');
    requireValue(object(preferences) && (!preferences.library || object(preferences.library)), 'invalid_preferences', '资料格式无效。');
    const library = object(preferences.library) ? preferences.library : {};
    requireValue(!Object.hasOwn(library, 'drafts'), 'invalid_drafts', '请使用草稿增量保存。');
    const oldLibrary = object(previous.library) ? previous.library : {};
    const drafts = new Map(Object.entries(object(oldLibrary.drafts) ? oldLibrary.drafts : {}));
    for (const key of changes.remove) drafts.delete(key);
    for (const [key, value] of Object.entries(changes.set)) {
        requireValue(!object(value) || !value.directory, 'draft_not_loaded', '草稿尚未完整读取，请重试。');
        drafts.set(key, value);
    }
    return { ...preferences, library: { ...library, drafts: Object.fromEntries(drafts) } };
}
