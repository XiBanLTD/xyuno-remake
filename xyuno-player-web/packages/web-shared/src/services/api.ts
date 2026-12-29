import { combineAbortSignals } from './abort-signals';
import { digest } from '../../../contracts/runtime/device-memory.mjs';
import { markReply } from './reply-timing';
import type { Workspace } from '../../../contracts/types';
import { playerFetch, playerPlatform } from './player-platform';
import { appPath } from '../paths';
import { BusinessWorkspace, type WorkspaceSaveResult } from './business';
import { browserSessionHeaders, usesBrowserSession, sessionRevoked } from './browser-session';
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
// Only buffered 4A candidates can renew the local read window. Bound even
// continuous transport activity by the existing 280s order check.
function candidateWindow(timeout: number) {
  const stop = new AbortController();
  const deadline = performance.now() + 280000;
  let timer: ReturnType<typeof setTimeout>;
  function renew() {
    clearTimeout(timer);
    const left = deadline - performance.now();
    if (left <= 0) return stop.abort();
    timer = setTimeout(() => stop.abort(), Math.min(timeout, left));
  }
  renew();
  return { signal: stop.signal, renew, dispose: () => clearTimeout(timer) };
}

export class GatewayApi {
  business?: BusinessWorkspace;
  constructor(private key: string) {}
  deliveryLogin() {
    return digest(usesBrowserSession(this.key) ? browserSessionHeaders(this.key)['X-CSRF-Token'] : this.key);
  }
  sessionCurrent() {
    try {
      if (usesBrowserSession(this.key)) browserSessionHeaders(this.key);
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
    frame?: (data: Record<string, any>) => void | Promise<void>,
    trackCandidateActivity = false,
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
    const timeout = path === '/api/v1/local-chat' || path === '/api/v1/local-chat/backup' ? 235000 : 45000;
    const candidate = trackCandidateActivity && path === '/api/v1/local-chat' ? candidateWindow(timeout) : undefined;
    const deadline = candidate?.signal ?? AbortSignal.timeout(timeout);
    const combined = signal ? combineAbortSignals([signal, deadline]) : undefined;
    let response: Response;
    try {
      response = await playerFetch(
        path.startsWith('/app2-api/') || path.startsWith('/api/v1/')
          ? appPath(path)
          : path,
        {
          method,
          headers: {
            ...(usesBrowserSession(this.key) ? browserSessionHeaders(this.key) : { Authorization: `Bearer ${this.key}` }),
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
      candidate?.dispose();
      if (signal?.aborted) throw new ApiError('cancelled', '查询已停止');
      throw new ApiError('connection_error', '网络连接失败，请稍后重试');
    }
    let result: any;
    try {
      if (response.ok && response.body && response.headers.get('content-type')?.includes('ndjson')) {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          markReply(idempotencyKey,'read',part.value.length);
          buffer += part.value;
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line) continue;
            const data = JSON.parse(line);
            markReply(idempotencyKey,data.type==='result' ? 'terminal' : 'line',line.length);
            if (usesBrowserSession(this.key)) browserSessionHeaders(this.key);
            if (data.type === 'event' && data.event?.type === 'candidate.activity') {
              candidate?.renew();
              continue;
            }
            if (data.type === 'result') result = data;
            else if (data.type === 'error') throw new ApiError(data.code, data.message, 409);
            else await frame?.(data);
          }
        }
        if (!result) throw new Error('stream interrupted');
      } else result = await response.json();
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
      candidate?.dispose();
    }
    // A response from the old login must not enter the new account's stores.
    if (usesBrowserSession(this.key)) browserSessionHeaders(this.key);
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
    if (this.business) {
      const data = btoa(raw);
      const hash = await digest(data);
      let id = this.unresolvedImages.get(hash);
      if (!id) {
        const asset = await this.business.write('/assets', 'POST', { data }, undefined, hash);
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
      response = await playerFetch(appPath('/api/v1/assets/' + encodeURIComponent(id) + '/content'), {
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
