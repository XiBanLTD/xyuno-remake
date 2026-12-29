import { imageTone, type ImageTone } from '../image-tone';

export type ReadyCover = { url: string; tone: ImageTone; expires: number };
const ready = new Map<string, ReadyCover>();
const pending = new Map<string, Promise<ReadyCover>>();
const fallbackLifetime = 4 * 60_000;
let currentOwner: string | undefined;
let generation = 0;

// Memory only, bounded, and cleared when the active account changes.
export function coverKey(owner: string, imageId: string, url: string) {
  if (owner !== currentOwner) {
    currentOwner = owner;
    generation++;
    ready.clear();
    pending.clear();
  }
  return imageId ? `asset:${imageId}` : `url:${url}`;
}

function expiresAt(url: string) {
  const fallback = Date.now() + fallbackLifetime;
  try {
    const params = new URL(url, location.href).searchParams;
    const seconds = Number(params.get('Expires'));
    if (seconds > 0) return Math.min(fallback, seconds * 1000 - 30_000);
  } catch { /* Relative or unsigned image: use the bounded fallback TTL. */ }
  return fallback;
}

export function cachedCover(key: string) {
  const value = ready.get(key);
  if (!value || value.expires <= Date.now()) return undefined;
  ready.delete(key);
  ready.set(key, value);
  return value;
}

export function invalidateCover(key: string, url: string) {
  if (ready.get(key)?.url === url) ready.delete(key);
}

async function preloadImage(url: string, anonymous: boolean): Promise<HTMLImageElement> {
  const image = new Image();
  if (anonymous) image.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error('Cover load timed out')), 15_000);
    function finish(error?: Error) {
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (error) { image.src = ''; reject(error); } else resolve();
    }
    image.onload = () => finish();
    image.onerror = () => finish(new Error('Cover load failed'));
    image.src = url;
  });
  await image.decode();
  return image;
}

async function preload(url: string): Promise<ReadyCover> {
  const external = new URL(url, location.href).origin !== location.origin;
  // Read pixels when the remote server permits it. A non-CORS image remains
  // displayable via the original loading path, with the safe dark fallback.
  const image = await preloadImage(url, external).catch(error => {
    if (!external) throw error;
    return preloadImage(url, false);
  });
  return { url, tone: imageTone(image) || 'dark', expires: expiresAt(url) };
}

export function loadCover(key: string, resolveUrl: () => Promise<string>): Promise<ReadyCover> {
  const cached = cachedCover(key);
  if (cached) return Promise.resolve(cached);
  const inflight = pending.get(key);
  if (inflight) return inflight;
  const epoch = generation;
  const request = (async () => {
    const url = await resolveUrl();
    if (epoch !== generation || !url) throw new Error('Cover unavailable');
    const value = await preload(url);
    if (epoch !== generation) throw new Error('Cover account changed');
    ready.set(key, value);
    while (ready.size > 80) ready.delete(ready.keys().next().value!);
    return value;
  })();
  pending.set(key, request);
  const cleanup = () => { if (pending.get(key) === request) pending.delete(key); };
  void request.then(cleanup, cleanup);
  return request;
}
