/** Legacy IndexedDB preferences. Read only during an explicit save. */
import type { RoleCard, RoleArtwork } from '../../../contracts/types';
export type AvatarCrop = { x: number; y: number; zoom: number };
export type ArtworkPreferences = {
  source?: Blob;
  avatar?: Blob;
  crop?: AvatarCrop;
  origin?: 'cover' | 'manual';
  coverId?: string;
  holo: boolean;
};
export const MAX_COVER_BYTES = 5 * 1024 * 1024;
export function validateCover(file: File) {
  if (file.size > MAX_COVER_BYTES) throw new Error('图片不能超过 5 MB，请压缩后再试。');
  if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.type))
    throw new Error('请选择 JPG、PNG、GIF 或 WebP 图片。');
}
let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  return database ||= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('xinyuzhou-artwork-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('preferences');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}
export async function readArtworkPreferences(key: string): Promise<ArtworkPreferences | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('preferences').objectStore('preferences').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function cropAvatar(source: Blob, crop: AvatarCrop): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight) / crop.zoom;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(512, Math.round(side));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器不支持头像裁剪。');
    context.drawImage(image, (image.naturalWidth - side) * crop.x, (image.naturalHeight - side) * crop.y,
      side, side, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('头像裁剪失败，请重试。')), 'image/webp', .95,
    ));
  } finally { URL.revokeObjectURL(url); }
}

// Keeps the legacy record intact for rollback. New persisted metadata always
// wins, including an explicit empty object after removing artwork.
export async function migrateArtworkPreferences(role: RoleCard, accountId: string,
  upload: (file: File) => Promise<{ id: string }>): Promise<RoleArtwork | undefined> {
  if (role.artwork !== undefined || !accountId) return role.artwork;
  const previous = await readArtworkPreferences(accountId + ':' + role.id);
  if (!previous) return undefined;
  const artwork: RoleArtwork = { holo: previous.holo !== false };
  const crop = previous.crop || { x: .5, y: .5, zoom: 1 };
  if (previous.origin === 'cover' && previous.coverId === role.imageId && role.imageId)
    artwork.avatar = { imageId: role.imageId, crop, origin: 'cover' };
  else if (previous.origin === 'manual' && (previous.source || previous.avatar)) {
    const source = previous.source || previous.avatar!;
    const file = new File([source], 'legacy-avatar', { type: source.type });
    validateCover(file);
    const asset = await upload(file);
    artwork.avatar = { imageId: asset.id, crop: previous.source ? crop : { x: .5, y: .5, zoom: 1 }, origin: 'manual' };
  }
  return artwork;
}
