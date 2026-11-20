import type { Workspace } from '../types';
import { appPath } from '../paths';
import { BusinessWorkspace, type WorkspaceSaveResult } from './business';
import { browserSessionHeaders, usesBrowserSession } from './browser-session';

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
export class GatewayApi {
  business?: BusinessWorkspace;
  constructor(private key: string) {}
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
    if (!path.startsWith('/')) path = '/gateway/v1/' + path;
    if (usesBrowserSession(this.key) && path.startsWith('/gateway/v1/'))
      path = '/api/v1/platform/' + path.slice('/gateway/v1/'.length);
    if (
      !path.startsWith('/gateway/') &&
      !path.startsWith('/app2-api/') &&
      !path.startsWith('/api/v1/')
    )
      throw new ApiError('invalid_path', '暂时无法完成此操作，请刷新页面后重试。');
    let response: Response;
    try {
      response = await fetch(
        path.startsWith('/app2-api/') || path.startsWith('/api/v1/')
          ? appPath(path)
          : path,
        {
          method,
          headers: {
            ...(usesBrowserSession(this.key) ? browserSessionHeaders(this.key) : { Authorization: `Bearer ${this.key}` }),
            ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
            ...(body === undefined
              ? {}
              : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );
    } catch {
      if (signal?.aborted) throw new ApiError('cancelled', '查询已停止');
      throw new ApiError('connection_error', '网络连接失败，请稍后重试');
    }
    let result: any;
    try {
      result = await response.json();
    } catch {
      throw new ApiError(
        'invalid_response',
        '暂时无法读取结果，请稍后重试',
        response.status,
      );
    }
    // A response from the old login must not enter the new account's stores.
    if (usesBrowserSession(this.key)) browserSessionHeaders(this.key);
    if (!response.ok)
      throw new ApiError(
        result.error?.code || 'request_failed',
        result.error?.message || '请求失败',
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
    if (this.business) return this.business.load();
    return this.request('/app2-api/state');
  }
  save(
    state: Workspace,
    revision: number,
    writeId: string,
    retainDraftIds: string[] = [],
    manualDeleteIds: string[] = [],
  ): Promise<WorkspaceSaveResult> {
    if (this.business) return this.business.save(state, retainDraftIds, manualDeleteIds);
    return this.request('/app2-api/state', 'PUT', { state, revision, writeId });
  }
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
    if (this.business) {
      const asset = await this.business.write('/assets', 'POST', {
        data: btoa(raw),
      });
      return { id: asset.id, url: await this.imageResolve(asset.id) };
    }
    const uploaded = await this.request<{ image_id: string }>(
      '/gateway/v1/webapp/images',
      'POST',
      { action: 'upload', data: btoa(raw) },
    );
    return {
      id: uploaded.image_id,
      url: await this.imageResolve(uploaded.image_id),
    };
  }
  async imageContent(id: string): Promise<Blob> {
    if (!/^asset_[a-f0-9-]{36}$/.test(id))
      throw new ApiError('invalid_asset', '封面素材标识无效，请重新上传封面。');
    let response: Response;
    try {
      response = await fetch(appPath('/api/v1/assets/' + encodeURIComponent(id) + '/content'), {
        headers: usesBrowserSession(this.key) ? browserSessionHeaders(this.key) : { Authorization: 'Bearer ' + this.key },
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
    if (usesBrowserSession(this.key)) browserSessionHeaders(this.key);
    if (!blob.size || blob.size > 16 * 1024 * 1024)
      throw new ApiError('invalid_image', '封面过大或为空，暂时无法生成分享图。');
    return blob;
  }
  async imageResolve(id: string): Promise<string> {
    if (this.business && id.startsWith('asset_'))
      return (await this.business.read('/assets/' + encodeURIComponent(id)))
        .url;
    const result = await this.request<{
      images: Record<string, { url: string }>;
    }>('/gateway/v1/webapp/images', 'POST', { action: 'resolve', ids: [id] });
    const url = result.images?.[id]?.url;
    if (!url) throw new ApiError('image_not_found', '图片不存在或无权访问');
    return url;
  }
}
