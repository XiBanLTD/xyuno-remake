import { stagedAudio } from "./staged-audio.js";
import { randomUUID } from 'node:crypto';
import { BusinessError, fields, requireValue } from '../rules.js';
import { fingerprint } from '../idempotency/mutation.js';
import { MAX_ASSET_READ_BYTES } from './normalization.js';
import { imageIds } from './images.js';
import type { AssetInfo, AssetScope, AssetAccount, AssetContent, AssetReferences, AssetUnitOfWork, AssetStorage, AssetImageNormalizer, LegacyImageReader } from '../ports/assets.js';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
const info = (a: AssetInfo) => ({
    id: a.id,
    width: a.width,
    height: a.height,
    bytes: a.bytes,
});
export class AssetService {
    collecting: boolean | undefined;
    constructor(private readonly unit: AssetUnitOfWork, readonly storage: AssetStorage | null, private readonly normalizer: AssetImageNormalizer, private readonly legacy: LegacyImageReader) { }
    async privateAccess(c: AssetScope, account: AssetAccount, assetId: string) {
        const row = (await c.repository.privateAccess(assetId, account.id)).rows[0];
        if (!row || row.object_key.endsWith('.wav'))
            throw new BusinessError('missing', 'asset_not_found', '图片不存在或没有使用权限。');
        return row;
    }
    async references(c: AssetScope, account: AssetAccount, kind: string, resource: string, content: AssetContent, { publication = false, additionalIds = [], preserve = kind === 'conversation' }: AssetReferences = {}) {
        const ids = [...new Set([...imageIds(content), ...additionalIds])].sort();
        // Legacy IDs remain readable by their old owner, but cannot be shared until imported.
        for (const assetId of ids) {
            if (!assetId.startsWith('asset_')) {
                requireValue(!publication, 'asset_migration_required', '请重新上传作品封面后再发布。', 'conflict');
                continue;
            }
            await this.privateAccess(c, account, assetId);
        }
        // Conversations retain image grants for historical messages, candidates and
        // earlier snapshots until the conversation itself is deleted. Replacing a
        // card or selecting another branch must not revoke images from history.
        if (!preserve)
            await c.repository.clearReferences(account.id, kind, resource);
        for (const assetId of ids.filter((x) => x.startsWith('asset_')))
            await this.grant(c, account, assetId, kind, resource);
    }
    async grant(c: AssetScope, account: AssetAccount, assetId: string, kind: string, resource: string) {
        const asset = (await c.repository.lockReady(assetId)).rows[0];
        requireValue(!!asset, 'asset_not_found', '图片不存在或正在清理。', 'missing');
        await c.repository.grant(assetId, account.id, kind, resource);
    }
    async readable(account: AssetAccount, assetId: string) {
        requireValue(!!this.storage, 'assets_unavailable', '暂时无法加载图片，请稍后重试。', 'unavailable');
        const row = (await this.unit.repository.readable(assetId, account.id)).rows[0];
        if (!row || row.object_key.endsWith('.wav'))
            throw new BusinessError('missing', 'asset_not_found', '图片不存在或没有访问权限。');
        return row;
    }
    async resolve(account: AssetAccount, assetId: string) {
        const row = await this.readable(account, assetId);
        try {
            return {
                ...info(row),
                url: await this.storage!.sign(row.object_key),
                expires_at: Math.floor(Date.now() / 1000) + 300,
            };
        }
        catch {
            throw new BusinessError('upstream', 'asset_storage_error', '图片存储暂不可用。');
        }
    }
    async content(account: AssetAccount, assetId: string) {
        // Never accept URLs/object keys from the caller. The existing reference
        // grants authorize a database-owned key before any OSS request is made.
        const row = await this.readable(account, assetId);
        requireValue(typeof this.storage!.read === 'function', 'assets_unavailable', '暂时无法读取封面，请稍后重试。', 'unavailable');
        requireValue(Number(row.bytes) > 0 && Number(row.bytes) <= MAX_ASSET_READ_BYTES, 'asset_read_too_large', '封面过大，暂时无法生成分享图。', 'payload_too_large');
        try {
            const data = await this.storage!.read!(row.object_key);
            if (!Buffer.isBuffer(data) || data.length !== Number(row.bytes) || data.length > MAX_ASSET_READ_BYTES ||
                data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP')
                throw new Error('Invalid stored image');
            // A withdrawal/deletion while storage was reading revokes a new export.
            await this.readable(account, assetId);
            return data;
        }
        catch (error) {
            if (error instanceof BusinessError)
                throw error;
            throw new BusinessError('upstream', 'asset_storage_error', '封面读取失败，请稍后重试。');
        }
    }
    async upload(account: AssetAccount, key: unknown, body: unknown, stagingTenant?:string, audio=false) {
        fields(body, stagingTenant ? ['data'] : ['data', 'legacy_image_id']);
        requireValue(!!this.storage, 'assets_unavailable', '暂时无法上传图片，请稍后重试。', 'unavailable');
        requireValue((typeof body.data === 'string') !== 'legacy_image_id' in body, 'invalid_image', '请选择上传图片或迁移旧图片。');
        // Validate the request key before decoding or accessing upstream.
        requireValue(typeof key === 'string' && /^[a-zA-Z0-9_.:-]{8,140}$/.test(key), 'idempotency_key_required', '图片上传请求缺少标识，请刷新后重试。');
        const mapped = body.legacy_image_id
            ? (await this.unit.repository.mapped(account.id, body.legacy_image_id)).rows[0]
            : null;
        const encoded = mapped
            ? null
            : body.legacy_image_id
                ? await this.readLegacy(account, body.legacy_image_id)
                : body.data;
        const normalized = mapped ? null : audio ? stagedAudio(encoded) : await this.normalizer.normalize(encoded),
            digest = fingerprint(stagingTenant?{generation_staging:stagingTenant,body,...(audio&&{audio:true})}:body);
        const asset = await this.unit.mutate(account, key + ':prepare', { digest }, async (c) => {
            if(stagingTenant) requireValue(await c.repository.ownerInTenant(account.id,stagingTenant),'account_unavailable','接收账号不存在。','missing');
            await c.enforce(account);
            if (mapped)
                return mapped;
            const count = (await c.repository.count(account.id)).rows[0].n;
            requireValue(count < 200, 'asset_quota', '图片库已满，请整理不再使用的图片。', 'payload_too_large');
            const aid = id('asset'), object = `webapp2-assets/${aid}.${audio?'wav':'webp'}`;
            return (await c.repository.create(aid, account.id, object, normalized!.width, normalized!.height, normalized!.data.length)).rows[0];
        });
        const current = (await this.unit.repository.status(asset.id)).rows[0];
        requireValue(current && ['pending', 'ready'].includes(current.status), 'asset_expired', '这次上传已删除，请重新上传。', 'conflict');
        if (current.status === 'pending') {
            try {
                await this.storage.put(asset.object_key, normalized!.data);
            }
            catch {
                throw new BusinessError('upstream', 'asset_storage_error', '图片上传失败，请重试。');
            }
        }
        try {
            return await this.unit.mutate(account, key + ':finish', { digest }, async (c) => {
                // Storage I/O happens without the account lock. The account may have
                // been deactivated since prepare; never recreate its image grants.
                if(stagingTenant) requireValue(await c.repository.ownerInTenant(account.id,stagingTenant),'account_unavailable','接收账号不存在。','missing');
                await c.enforce(account);
                await c.repository.ready(asset.id);
                if(!stagingTenant) await this.grant(c, account, asset.id, 'upload', asset.id);
                if (body.legacy_image_id)
                    await c.repository.mapLegacy(account.id, body.legacy_image_id, asset.id);
                return {...info(asset),...(audio&&{mime:'audio/wav'})};
            });
        }
        catch (error) {
            if (error instanceof BusinessError && error.code === 'account_unavailable') {
                // This upload may already exist in storage. Make its exact unreferenced
                // pending object eligible for the normal retryable cleanup worker.
                await this.unit.repository.expirePending(asset.id, account.id);
            }
            throw error;
        }
    }
    async readLegacy(account: AssetAccount, legacyId: unknown) {
        requireValue(typeof legacyId === 'string' && /^[a-f0-9]{64}$/.test(legacyId), 'invalid_image', '无效的旧图片编号。');
        return this.legacy.read(account, legacyId, this.storage!.legacyHost);
    }
    async remove(c: AssetScope, account: AssetAccount, assetId: string, body: unknown) {
        fields(body, []);
        await this.privateAccess(c, account, assetId);
        await c.repository.removeUpload(account.id, assetId);
        const remaining = (await c.repository.referenceCount(assetId)).rows[0].n;
        if (!remaining)
            await c.repository.deleting(assetId);
        return { id: assetId, released: true, retained: remaining > 0 };
    }
    async collect() {
        if (!this.storage || this.collecting)
            return;
        this.collecting = true;
        try {
            const rows = await this.unit.transaction(async (c) => {
                // All reference writers lock the asset before adding a reference.
                const candidates = (await c.repository.collectionCandidates()).rows;
                const eligible = [];
                for (const asset of candidates) {
                    const refs = await c.repository.referencesExist(asset.id);
                    if (refs.rows.length)
                        continue;
                    await c.repository.markCollecting(asset.id);
                    eligible.push(asset);
                }
                return eligible;
            });
            for (const asset of rows) {
                try {
                    await this.storage.delete(asset.object_key);
                    await this.unit.repository.deleted(asset.id);
                }
                catch {
                    /* A later sweep retries the same dedicated object key. */
                }
            }
        }
        finally {
            this.collecting = false;
        }
    }
}
