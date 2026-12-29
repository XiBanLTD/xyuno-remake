import { combineAbortSignals } from './abort-signals';
import type { Workspace } from '../../../contracts/types';
import { playerFetch, playerPlatform } from './player-platform';
import { appPath } from '../paths';
import { BusinessWorkspace, type WorkspaceSaveResult } from './business';
import { browserSessionHeaders, sessionRevoked } from './browser-session';
import { authoringError } from './user-messages';

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 0,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
async function digest(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export class GatewayApi {
  business?: BusinessWorkspace;
  constructor(private key: string) {}
  sessionCurrent() {
    try {
      browserSessionHeaders(this.key);
      return true;
    } catch { return false; }
  }
  async enableBusiness() {
    const health = await this.request('/app2-api/health');
    if (!health.business_available) return;
    this.business = new BusinessWorkspace(this);
    await this.business.initialize();
  }
  async request<T = any>(
    path: string,
    method = 'GET',
    body?: unknown,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!path.startsWith('/')) path = '/api/v1/platform/' + path;
    if (!path.startsWith('/app2-api/') && !path.startsWith('/api/v1/'))
      throw new ApiError('invalid_path', '暂时无法完成此操作，请刷新页面后重试。');
    const deadline = AbortSignal.timeout(45000);
    const combined = signal ? combineAbortSignals([signal, deadline]) : undefined;
    let response: Response;
    try {
      response = await playerFetch(
        appPath(path),
        {
          method,
          headers: {
            ...browserSessionHeaders(this.key),
            ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
            ...(body === undefined || body instanceof FormData
              ? {}
              : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
          signal: combined?.signal ?? deadline,
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );
    } catch {
      combined?.dispose();
      if (signal?.aborted) throw new ApiError('cancelled', '查询已停止');
      throw new ApiError('connection_error', '网络连接失败，请稍后重试');
    }
    let result: any;
    try {
      result = await response.json();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted) throw new ApiError('cancelled', '操作已停止。');
      throw new ApiError(
        'invalid_response',
        '暂时无法读取结果，请稍后重试',
        response.status,
      );
    } finally {
      combined?.dispose();
    }
    // A response from the old login must not enter the new account's stores.
    browserSessionHeaders(this.key);
    if (response.status === 401 && result.error?.code === 'session_expired') sessionRevoked(this.key);
    if (!response.ok)
      throw new ApiError(
        result.error?.code || 'request_failed',
        playerPlatform && result.error?.code === 'device_update_required' ? '请更新应用后继续，本机记录已保留。' :
        /\/(works|conversations|card\/import)(\/|$)/.test(path) && /^invalid_|^missing_field$/.test(result.error?.code || '') && typeof result.error?.message === 'string'
          ? authoringError(result.error.message) : result.error?.message || '请求失败',
        response.status,
        result.error || {},
      );
    return result as T;
  }
  state(): Promise<{
    revision: number;
    state: Workspace | null;
    writeId: string;
  }> {
    return this.business!.load();
  }
  save(
    state: Workspace,
    _revision: number,
    _writeId: string,
    retainDraftIds: string[] = [],
    manualDeleteIds: string[] = [],
  ): Promise<WorkspaceSaveResult> {
    return this.business!.save(state, retainDraftIds, manualDeleteIds);
  }
  // Scoped to this login. Crop retries may wrap the original bytes in a new File.
  private unresolvedImages = new Map<string, string>();
  async imageUpload(file: File): Promise<{ id: string; url: string }> {
    if (file.size > 5 * 1024 * 1024)
      throw new ApiError('image_too_large', '图片不能超过 5 MB');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type))
      throw new ApiError('invalid_image', '请选择 PNG、JPEG、WebP 或 GIF 图片');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (file.type === 'image/gif' || file.type === 'image/webp') {
      let animated = file.type === 'image/gif';
      if (file.type === 'image/gif') {
        let frames = 0;
        for (let i = 0; i < bytes.length - 1; i++) if (bytes[i] === 0x2c) frames++;
        animated = frames > 1;
      } else {
        for (let i = 0; i < bytes.length - 3; i++)
          if ((bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x4d && bytes[i + 3] === 0x46) || (bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d)) { animated = true; break; }
      }
      if (animated && file.size > 5 * 1024 * 1024)
        throw new ApiError('animation_too_large', '动图不能超过 5 MB');
    }
    let raw = '';
    for (let offset = 0; offset < bytes.length; offset += 8192)
      raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    const data = btoa(raw);
    const hash = await digest(data);
    let id = this.unresolvedImages.get(hash);
    if (!id) {
      const asset = await this.business!.write('/assets', 'POST', { data }, undefined, hash);
      id = String(asset.id);
      if (this.unresolvedImages.size >= 16)
        this.unresolvedImages.delete(this.unresolvedImages.keys().next().value!);
      this.unresolvedImages.set(hash, id);
    }
    try {
      const url = await this.imageResolve(id);
      this.unresolvedImages.delete(hash);
      return { id, url };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) this.unresolvedImages.delete(hash);
      throw error;
    }
  }
  async imageContent(id: string): Promise<Blob> {
    if (!/^asset_[a-f0-9-]{36}$/.test(id))
      throw new ApiError('invalid_asset', '封面素材标识无效，请重新上传封面。');
    let response: Response;
    try {
      response = await playerFetch(appPath('/api/v1/assets/' + encodeURIComponent(id) + '/content'), {
        headers: browserSessionHeaders(this.key),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(30000),
      });
    } catch { throw new ApiError('connection_error', '封面读取失败，请检查网络后重试。'); }
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new ApiError(result.error?.code || 'asset_read_failed', result.error?.message || '封面读取失败，请重试。', response.status);
    }
    if (response.headers.get('content-type')?.split(';')[0] !== 'image/webp')
      throw new ApiError('invalid_image', '封面返回格式不正确，请重试。');
    const blob = await response.blob();
    browserSessionHeaders(this.key);
    if (!blob.size || blob.size > 16 * 1024 * 1024)
      throw new ApiError('invalid_image', '封面过大或为空，暂时无法生成分享图。');
    return blob;
  }
  async imageResolve(id: string): Promise<string> {
    if (!id.startsWith('asset_')) throw new ApiError('image_not_found', '图片不存在或无权访问');
    return (await this.business!.read('/assets/' + encodeURIComponent(id))).url;
  }
}
