import { watch } from 'vue';
import { app, resolvePortrait } from '../store';

// Asset links are signed. Retain only a short-lived working set per login.
const urls = new Map<string, { url: string; until: number }>();
const pending = new Map<string, Promise<string>>();
watch(() => [app.key, app.authenticated], () => {
  urls.clear();
  pending.clear();
}, { flush: 'sync' });

export function avatarImage(id: string): string | Promise<string> {
  const cached = urls.get(id);
  if (cached && cached.until > Date.now()) return cached.url;
  const inflight = pending.get(id);
  if (inflight) return inflight;
  const request = resolvePortrait(id).then(async url => {
    if (!url) return '';
    const image = new Image();
    image.src = url;
    await image.decode();
    if (pending.get(id) === request) {
      urls.delete(id);
      if (urls.size >= 64) urls.delete(urls.keys().next().value!);
      urls.set(id, { url, until: Date.now() + 120000 });
    }
    return url;
  }).finally(() => {
    if (pending.get(id) === request) pending.delete(id);
  });
  pending.set(id, request);
  return request;
}
