import sharp from 'sharp';
import type { ImageDecoder } from '../../business/ports/assets.js';
sharp.cache({ memory: 16, files: 0, items: 20 });
sharp.concurrency(1);
export class SharpImageDecoder implements ImageDecoder {
    async inspect(bytes: Buffer) {
        const image = sharp(bytes, { limitInputPixels: 16000000, failOn: 'warning' }), metadata = await image.metadata();
        return { metadata, async encode(animated: boolean) {
                const decoder = animated ? sharp(bytes, { animated: true, limitInputPixels: 32000000, failOn: 'warning' }) : image;
                const result = await decoder.rotate().resize({ width: animated ? 1024 : 1600, height: animated ? 1024 : 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, effort: 3 }).toBuffer({ resolveWithObject: true });
                return { data: result.data, width: result.info.width, height: result.info.pageHeight || result.info.height };
            } };
    }
}
