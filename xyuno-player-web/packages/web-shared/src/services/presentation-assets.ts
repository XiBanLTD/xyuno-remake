type AssetResult = { urls: Record<string, string>; failed: string[] };
type Entry = { promise: Promise<string>; expires: number; url?: string };
const cache = new Map<string, Entry>();
const assetPattern = /^asset_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** Only an authenticated asset resolver can produce URLs; drafts contain IDs. */
export async function resolveAssetUrls(
  ids: string[],
  owner: string,
  resolve: (id: string) => Promise<string>,
): Promise<AssetResult> {
  const urls: Record<string, string> = {};
  const failed: string[] = [];
  if (!owner) return { urls, failed: [...new Set(ids)] };
  const now = Date.now();
  for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key);
  // Account changes do not reuse another account's signed URL.
  const entries = [...new Set(ids)].filter((id) => assetPattern.test(id));
  await Promise.all(entries.map(async (id) => {
    const key = `${owner}\0${id}`;
    let entry = cache.get(key);
    if (!entry) {
      const promise = resolve(id).then((value) => {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
          throw new Error('素材地址不可用');
        return url.href;
      });
      entry = { promise, expires: now + 240000 };
      const pending = entry;
      void promise.then((url) => { pending.url = url; }, () => {});
      cache.set(key, entry);
    }
    try { urls[id] = await entry.promise; }
    catch { cache.delete(key); failed.push(id); }
  }));
  return { urls, failed };
}

/** Drop only the failed signature, keeping another frame's refresh in flight. */
export function invalidateAssetUrl(id: string, owner: string, failedUrl: string) {
  const key = `${owner}\0${id}`;
  if (cache.get(key)?.url === failedUrl) cache.delete(key);
}
