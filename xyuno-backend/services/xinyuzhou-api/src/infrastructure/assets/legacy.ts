import { BusinessError, requireValue } from '../../business/rules.js';
import { MAX_IMAGE_BYTES } from '../../business/assets/normalization.js';
import type { LegacyImageReader, AssetAccount } from '../../business/ports/assets.js';
interface LegacyImagesResponse {
    images?: Record<string, {
        url?: string;
    }>;
}
export class UpstreamLegacyImages implements LegacyImageReader {
    constructor(private readonly upstream: string, private readonly fetcher: typeof fetch = (...args) => fetch(...args)) { }
    async read(account: AssetAccount, legacyId: string, legacyHost: string | undefined) {
        let response: Response | undefined;
        try {
            response = await this.fetcher(this.upstream + '/gateway/v1/webapp/images', { method: 'POST', headers: { Authorization: `Bearer ${account.credential}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'resolve', ids: [legacyId] }), redirect: 'error', signal: AbortSignal.timeout(10000) });
            if (!response.ok)
                throw new Error();
            const data = await response.json() as LegacyImagesResponse, url = new URL(data.images?.[legacyId]?.url as string);
            requireValue(url.protocol === 'https:' && url.hostname === legacyHost && !url.username && !url.password, 'asset_not_found', '旧图片未授权。', 'missing');
            response = await this.fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
            if (!response.ok)
                throw new Error();
            let size = 0;
            const chunks: Uint8Array[] = [];
            for await (const chunk of response.body!) {
                size += chunk.length;
                if (size > MAX_IMAGE_BYTES)
                    throw new Error();
                chunks.push(chunk);
            }
            return Buffer.concat(chunks).toString('base64');
        }
        catch {
            await response?.body?.cancel().catch(() => { });
            throw new BusinessError('upstream', 'legacy_asset_unavailable', '旧图片读取失败，请稍后重试或重新上传。');
        }
    }
}
