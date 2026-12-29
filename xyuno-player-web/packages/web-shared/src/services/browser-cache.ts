import { playerPlatform } from './player-platform';
import { randomId } from './random-id';

/** Large recovery copies belong in IndexedDB, never in localStorage. Values
 * are strings so migration can verify the exact bytes before removing source. */
export interface CacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
let database: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('xinyuzhou2-recovery', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('copies');
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('请关闭旧页面后重试本机存储。'));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); database = undefined; };
        resolve(db);
      };
    }).catch(error => { database = undefined; throw error; });
  }
  return database;
}
async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('copies', mode);
    const request = action(tx.objectStore('copies'));
    // Request success alone does not mean the write was committed.
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = tx.onerror = () => reject(tx.error || request.error || new Error('本机存储写入失败'));
  });
}
function chat(key:string) {
  if (!playerPlatform || /^xinyuzhou2:workspace:guest(?::|$)/.test(key) || key.includes(':editor:')) return;
  if (/^xinyuzhou2:(?:workspace|legacy-workspace|session-ui):/.test(key)) return playerPlatform.storage;
}
export const browserCache: CacheStorage = {
  async getItem(key) { const storage=chat(key); if (storage) return storage.copy(key); return (await transaction('readonly', store => store.get(key))) ?? null; },
  async setItem(key, value) {
    const storage=chat(key);
    const write=storage ? storage.copy(key,value) : transaction('readwrite', store => store.put(value, key));
    playerPlatform?.updates?.hold(write);
    await write;
  },
  async removeItem(key) { const storage=chat(key); if (storage) { await storage.copy(key,null); return; } await transaction('readwrite', store => store.delete(key)); },
};
export async function cacheKeys(prefix: string): Promise<string[]> {
  const storage=chat(prefix);
  if (storage) return (await storage.entries(prefix,true)).map(row=>row.key);
  return (await transaction('readonly', store => store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')))).map(String);
}
export async function cacheEntries(prefix: string): Promise<Array<{ key: string; value: string }>> {
  const storage=chat(prefix);
  if (storage) return storage.entries(prefix,false);
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('copies', 'readonly');
    const request = tx.objectStore('copies').openCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    const entries: Array<{ key: string; value: string }> = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) { entries.push({ key: String(cursor.key), value: cursor.value }); cursor.continue(); }
    };
    tx.oncomplete = () => resolve(entries);
    tx.onabort = tx.onerror = () => reject(tx.error || request.error);
  });
}
/** Archive a legacy cache even if another tab has already created a newer
 * snapshot. Never erase that newer snapshot with an older migration. */
export async function migrateWorkspaceCache(storage: Storage, key: string, cache = browserCache) {
  if (chat(key)) return;
  const original = storage.getItem(key);
  if (original === null) return;
  const archive = key + ':localStorage-original';
  await cache.setItem(archive, original);
  if (await cache.getItem(archive) !== original) throw new Error('本机副本校验失败');
  if (await cache.getItem(key) === null) {
    await cache.setItem(key, original);
    if (await cache.getItem(key) !== original) throw new Error('本机副本校验失败');
  }
  // A different window may have edited localStorage while we awaited IDB.
  if (storage.getItem(key) === original) storage.removeItem(key);
}
let tab: string | undefined;
export function cacheTabId() {
  if (!tab) {
    try { tab = sessionStorage.getItem('xinyuzhou2:cache-tab') || undefined; } catch { /* disabled */ }
    tab ||= randomId();
    try { sessionStorage.setItem('xinyuzhou2:cache-tab', tab); } catch { /* each open still gets its own copy */ }
  }
  return tab;
}

// Each editor mount owns its writes. Never replace a pre-refresh or other tab's
// last copy. The put and pruning commit together, including on quota failure.
export async function writeEditorVersion(prefix: string, key: string, value: string) {
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('copies', 'readwrite');
    const store = tx.objectStore('copies');
    store.put(value, key);
    const keys = store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    keys.onsuccess = () => {
      for (const old of keys.result.filter(k => k !== key).slice(0, -9)) store.delete(old);
    };
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('本机草稿未保存'));
  });
}
