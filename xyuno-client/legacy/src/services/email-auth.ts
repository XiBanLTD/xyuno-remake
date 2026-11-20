import { appPath } from '../paths';
import { ApiError } from './api';
import { browserSessionHeaders } from './browser-session';

export async function emailAuthRequest<T>(action: string, body?: unknown): Promise<T> {
  if (!['capabilities', 'email-code', 'register', 'login', 'session', 'exchange', 'logout', 'appeal'].includes(action))
    throw new ApiError('invalid_path', '认证操作不存在。');
  if (body !== undefined && !window.isSecureContext)
    throw new ApiError('https_required', '邮箱认证需要 HTTPS 安全连接，请使用安全访问地址。');
  let response: Response;
  try {
    response = await fetch(appPath('/api/v1/auth/' + action), {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(action === 'logout' ? browserSessionHeaders() : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000),
    });
  } catch { throw new ApiError('connection_error', '网络连接失败，请稍后重试；已填写内容仍保留。'); }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new ApiError(result?.error?.code || 'auth_unavailable',
    result?.error?.message || '认证服务暂不可用，请稍后重试。', response.status, result?.error || {});
  return result as T;
}
