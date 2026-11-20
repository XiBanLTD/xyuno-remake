import type { RoleImageStorage } from '../ports/role-images.js';
import type { VoiceOssClient } from './voice-uploads.js';
export class OssRoleImageStorage implements RoleImageStorage {
    constructor(private readonly bucket: VoiceOssClient) {}
    async put(key: string, bytes: Uint8Array) {
        await this.bucket.put(key, Buffer.from(bytes), { headers: { 'x-oss-object-acl': 'private', 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=3600' } });
    }
    async sign(key: string) { return this.bucket.signatureUrl(key, { method: 'GET', expires: 3600 }); }
}
