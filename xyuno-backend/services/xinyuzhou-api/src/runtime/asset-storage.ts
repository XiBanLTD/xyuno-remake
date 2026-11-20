import { ImageNormalizer } from '../business/assets/normalization.js';
import { SharpImageDecoder } from '../infrastructure/assets/images.js';
import { legacyAsync } from '../api/failures.js';
export { MAX_IMAGE_BYTES, MAX_ANIMATED_IMAGE_BYTES, MAX_ASSET_READ_BYTES } from '../business/assets/normalization.js';
export { assetStorageFromConfig } from '../infrastructure/assets/storage.js';
export const assetImageNormalizer = new ImageNormalizer(new SharpImageDecoder());
export const normalizeImage = (encoded: unknown) => legacyAsync(() => assetImageNormalizer.normalize(encoded));
