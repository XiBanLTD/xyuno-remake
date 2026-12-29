import { browserCache, cacheEntries, cacheKeys, writeEditorVersion } from './browser-cache';
import { randomId } from './random-id';
import type { RoleCard, Story } from '../../../contracts/types';
import type { PublicationVisibility } from './publication-visibility';

export type EditorCopy = {
  content: RoleCard | Story;
  variables: string;
  idea: string;
  visibility: PublicationVisibility;
  page?: string;
  at?: number;
};
export type SavedEditor = EditorCopy & { key: string; draft: string };
const scope = (account: string) => 'xinyuzhou2:workspace:' + account + ':editor:';
const prefix = (account: string, draft: string) => scope(account) + 'v2:' + encodeURIComponent(draft) + ':';

function draftOf(account: string, key: string) {
  const tail = key.slice(scope(account).length);
  try {
    return tail.startsWith('v2:') ? decodeURIComponent(tail.split(':')[1]) : tail.slice(tail.indexOf(':') + 1);
  } catch { return ''; }
}

export async function hasEditorCopies(account: string, draft?: string) {
  return !!account && (await cacheKeys(scope(account))).some(key => {
    const name = draftOf(account, key);
    return draft ? name === draft : /^(role|story):.+/.test(name);
  });
}

export async function editorCopies(account: string, draft?: string) {
  const result: SavedEditor[] = [];
  if (!account) return result;
  for (const { key, value } of await cacheEntries(scope(account))) {
    const name = draftOf(account, key);
    if (draft && name !== draft) continue;
    try {
      const data = JSON.parse(value);
      const id = data?.content?.id;
      if (typeof id !== 'string' || !id || (name !== 'role:' + id && name !== 'story:' + id)) continue;
      if (name.startsWith('story:') && !Array.isArray(data.content.chapters)) continue;
      if (data.content.builtIn || data.content.sourcePublicationId) continue;
      result.push({ ...data, draft: name, key });
    } catch { /* A malformed legacy copy must not hide other drafts. */ }
  }
  return result.sort((a,b) => (b.at || 0) - (a.at || 0));
}

export function editorWriter(account: string, draft: string) {
  const base = prefix(account, draft);
  const owned = new Set<string>();
  let key = '', start = 0, page = '';
  return {
    checkpoint() { key = ''; },
    async write(copy: EditorCopy) {
      const at = Date.now();
      if (!key || at - start >= 20000 || page !== copy.page) {
        key = base + at + ':' + randomId();
        start = at;
        page = copy.page || '';
        owned.add(key);
      }
      await writeEditorVersion(base, key, JSON.stringify({ ...copy, at }));
    },
    async clear() {
      key = '';
      const keys = [...owned];
      owned.clear();
      await Promise.all(keys.map(k => browserCache.removeItem(k)));
    },
  };
}
