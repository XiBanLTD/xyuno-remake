import { browserCache, migrateWorkspaceCache, type CacheStorage } from './browser-cache';
/** Copy and verify before deleting. A failed migration leaves its source and
 * credential available for an explicit retry; it never looks like success. */
export async function migrateLegacyCache(storage: Storage, legacyKey: string, accountId: string, cache: CacheStorage = browserCache) {
  if (!legacyKey) return;
  const source = 'xinyuzhou2:workspace:' + legacyKey.split('.')[0];
  const original = storage.getItem(source);
  if (original !== null) {
    const backup = 'xinyuzhou2:legacy-workspace:' + accountId;
    const target = 'xinyuzhou2:workspace:' + accountId;
    await migrateWorkspaceCache(storage, target, cache);
    await cache.setItem(backup, original);
    if (await cache.getItem(backup) !== original) throw new Error('本机草稿迁移未完成，请释放浏览器空间后重试。');
    const existing = await cache.getItem(target);
    let merged = original;
    if (existing !== null) {
      const current = JSON.parse(existing), legacy = JSON.parse(original);
      // Keep the newer account snapshot; carry every pending operation by its
      // conversation/request pair so login recovery can reconcile it with PG.
      const requests = new Map<string, unknown>();
      for (const row of [...(current.sessions || []), ...(current.recoverySubmissions || []), ...(legacy.sessions || [])])
        if (row?.id && row.pendingRequestId && row.pendingSubmission)
          requests.set(`${row.id}:${row.pendingRequestId}`, requests.get(`${row.id}:${row.pendingRequestId}`) || row);
      merged = JSON.stringify({ ...current, drafts: { ...legacy.drafts, ...current.drafts }, recoverySubmissions: [...requests.values()] });
    }
    await cache.setItem(target, merged);
    if (await cache.getItem(target) !== merged) throw new Error('本机请求恢复信息未保存，请重试。');
    if (storage.getItem(source) !== original) throw new Error('旧页面仍在写入，请关闭后重试迁移。');
    storage.removeItem(source);
  }
  storage.removeItem('xinyuzhou2:sk');
  if (storage.getItem('xinyuzhou2:sk')) throw new Error('旧登录信息未清除，请检查浏览器存储设置。');
}
