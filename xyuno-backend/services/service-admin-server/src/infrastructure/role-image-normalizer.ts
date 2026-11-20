import sharp from 'sharp';
import type { RoleImageNormalizer } from '../ports/role-images.js';
import { ManagementFailure } from '../business/errors.js';
import { Worker } from 'node:worker_threads';
async function thumbnail(bytes: Uint8Array, width: number, height: number) {
    if (width <= 1024 && height <= 1024) return { bytes, width, height };
    const worker = new Worker(new URL('./pillow-thumbnail-worker.ts', import.meta.url));
    try {
        return await new Promise<{ bytes: Uint8Array; width: number; height: number }>((resolve, reject) => {
            worker.once('error', reject);
            worker.once('exit', code => { if (code !== 0) reject(Error('Image resize worker failed')); });
            worker.once('message', (message: { result?: { bytes: Uint8Array; width: number; height: number } }) => message.result ? resolve(message.result) : reject(Error('Image resize failed')));
            worker.postMessage({ bytes, width, height });
        });
    } finally { await worker.terminate(); }
}
const maxBytes = 2 * 1024 * 1024;
export class SharpRoleImageNormalizer implements RoleImageNormalizer {
    async normalize(encoded: unknown) {
        if (typeof encoded !== 'string' || encoded.length > Math.floor((maxBytes + 2) / 3) * 4) throw new ManagementFailure('too_large', '图片不能超过 2 MiB。');
        try {
            if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw Error('base64');
            const bytes = Buffer.from(encoded, 'base64');
            if (!bytes.length || bytes.length > maxBytes) throw Error('size');
            const input = sharp(bytes, { limitInputPixels: 16000000, animated: false, failOn: 'warning', ignoreIcc: true });
            const metadata = await input.metadata();
            if (!['jpeg', 'png', 'webp'].includes(metadata.format ?? '') || !metadata.width || !metadata.height || metadata.width * metadata.height > 16000000) throw Error('format');
            let decoded: { data: Buffer; info: { width: number; height: number } };
            if (metadata.space === 'cmyk') {
                const source = await input.autoOrient().pipelineColourspace('cmyk').toColourspace('cmyk').raw().toBuffer({ resolveWithObject: true });
                const rgba = Buffer.alloc(source.data.length);
                for (let i = 0; i < rgba.length; i += 4) {
                    for (let c = 0; c < 3; c++) { const product = (255 - source.data[i + c]!) * (255 - source.data[i + 3]!) + 128; rgba[i + c] = ((product >> 8) + product) >> 8; }
                    rgba[i + 3] = 255;
                }
                decoded = { data: rgba, info: source.info };
            } else if (metadata.depth === 'ushort' && metadata.channels === 1) {
                const source = await input.autoOrient().pipelineColourspace('grey16').toColourspace('grey16').raw({ depth: 'ushort' }).toBuffer({ resolveWithObject: true });
                const rgba = Buffer.alloc(source.info.width * source.info.height * 4);
                for (let i = 0; i < rgba.length / 4; i++) { const value = Math.min(255, source.data.readUInt16LE(i * 2)); rgba.fill(value, i * 4, i * 4 + 3); rgba[i * 4 + 3] = 255; }
                decoded = { data: rgba, info: source.info };
            } else decoded = await input.autoOrient().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
            const scaled = await thumbnail(decoded.data, decoded.info.width, decoded.info.height);
            const output = await sharp(scaled.bytes, { raw: { width: scaled.width, height: scaled.height, channels: 4 } }).webp({ quality: 85, effort: 4 }).toBuffer({ resolveWithObject: true });
            return { bytes: output.data, width: output.info.width, height: output.info.height };
        } catch { throw new ManagementFailure('unprocessable', '请上传有效的 JPG、PNG 或 WebP 图片（不超过 1600 万像素）。'); }
    }
}
