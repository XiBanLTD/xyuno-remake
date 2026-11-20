import { createHash } from 'node:crypto';
import type { ImagePrincipal, RoleImageNormalizer, RoleImageRepository, RoleImageStorage } from '../ports/role-images.js';
import { ManagementFailure } from './errors.js';
const exact = (value: unknown, keys: string[]): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export class RoleImagesService {
    private busy = false;
    constructor(private readonly repository: RoleImageRepository, private readonly resolve: (key: unknown) => Promise<ImagePrincipal>, private readonly normalizer: RoleImageNormalizer, private readonly storage?: RoleImageStorage, private readonly now = () => Math.floor(Date.now() / 1000)) {}
    async handle(body: unknown) {
        if (!exact(body, ['api_key', 'request'])) throw new ManagementFailure('invalid', '需要 SK 和图片请求。');
        const principal = await this.resolve(body.api_key), request = body.request;
        if (!request || typeof request !== 'object' || Array.isArray(request)) throw new ManagementFailure('invalid', '无效图片请求。');
        const action = (request as Record<string, unknown>).action;
        if (!principal.scopes.includes(action === 'upload' ? 'history:write' : 'history:read')) throw new ManagementFailure('forbidden', '当前 SK 无图片访问权限。');
        if (!this.storage) throw new ManagementFailure('unavailable', '尚未配置角色图片存储。');
        const owner = principal.user;
        if (action === 'resolve' && exact(request, ['action', 'ids'])) {
            const ids = request.ids;
            if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id))) throw new ManagementFailure('invalid', '无效图片编号。');
            const images: Record<string, unknown> = {};
            for (const row of await this.repository.ready(owner)) if (ids.includes(row.id)) images[row.id] = { url: await this.storage.sign(row.object_key), expires_at: this.now() + 3600 };
            return { images };
        }
        if (action !== 'upload' || !exact(request, ['action', 'data'])) throw new ManagementFailure('invalid', '无效图片操作。');
        if (this.busy) throw new ManagementFailure('busy', '图片上传繁忙，请稍后重试。');
        this.busy = true;
        try {
            const image = await this.normalizer.normalize(request.data);
            const id = createHash('sha256').update(owner).update('\0').update(image.bytes).digest('hex');
            const key = 'role-images/' + createHash('sha256').update(owner).digest('hex') + '/' + id + '.webp';
            const previous = await this.repository.transaction(async store => {
                const existing = await store.existing(owner, id);
                if (!existing) {
                    if (await store.count(owner) >= 200) throw new ManagementFailure('too_large', '当前 SK 的图片库已满（200 张），请联系管理员整理。');
                    await store.insert({ id, device_id: owner, object_key: key, status: 'pending', size: image.bytes.length, width: image.width, height: image.height, created_at: this.now() });
                }
                return existing;
            });
            if (!previous || previous.status !== 'ready') {
                try { await this.storage.put(key, image.bytes); }
                catch { throw new ManagementFailure('upstream', '图片存储暂时不可用，请重试上传。'); }
                await this.repository.finish(owner, id);
            }
            return { image_id: id, width: image.width, height: image.height, bytes: image.bytes.length };
        } finally { this.busy = false; }
    }
}
