import { BusinessError, requireValue } from '../rules.js';
import type { ImageDecoder, AssetImageNormalizer } from '../ports/assets.js';
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_ANIMATED_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_ASSET_READ_BYTES = 16 * 1024 * 1024;
export class ImageNormalizer implements AssetImageNormalizer {
    private decoding = false;
    constructor(private readonly decoder: ImageDecoder) { }
    async normalize(encoded: unknown) {
        requireValue(typeof encoded === 'string' && encoded.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded), 'invalid_image', '请上传 5 MB 以内的 PNG、JPEG、WebP 或 GIF 图片。');
        const bytes = Buffer.from(encoded, 'base64');
        requireValue(bytes.length > 0 && bytes.length <= MAX_IMAGE_BYTES && bytes.toString('base64') === encoded, 'invalid_image', '图片不能超过 5 MB。', 'payload_too_large');
        requireValue(!this.decoding, 'image_busy', '正在处理图片，请稍后重试。', 'rate_limited');
        this.decoding = true;
        try {
            const image = await this.decoder.inspect(bytes), meta = image.metadata;
            requireValue(['png', 'jpeg', 'webp', 'gif'].includes(meta.format!), 'invalid_image', '请选择 PNG、JPEG、WebP 或 GIF 图片。');
            const animated = (meta.pages || 1) > 1;
            requireValue(!animated || bytes.length <= MAX_ANIMATED_IMAGE_BYTES, 'animation_too_large', '动图不能超过 5 MB。', 'payload_too_large');
            requireValue(!animated || (['gif', 'webp'].includes(meta.format!) && meta.pages! <= 60 && meta.width * (meta.pageHeight || meta.height) * meta.pages! <= 32000000 && (meta.delay || []).reduce((sum, delay) => sum + Math.max(delay, 20), 0) <= 30000), 'animation_too_large', '动态图最多60帧、30秒，总像素不得超过3200万。');
            return await image.encode(animated);
        }
        catch (error) {
            if (error instanceof BusinessError)
                throw error;
            throw new BusinessError('unprocessable', 'invalid_image', '图片无法读取或分辨率过大。');
        }
        finally {
            this.decoding = false;
        }
    }
}
