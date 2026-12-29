import { playerFetch } from '../services/player-platform';
import { appPath } from '../paths';
import { ApiError } from './api';
import { browserSessionHeaders } from './browser-session';
import { authFailure, authRequestId } from './auth-diagnostics';

// HTTP email authentication is available only when the server explicitly
// advertises an isolated LAN test mode. Production responses omit this flag.
let insecureHttpAuth = false;

export async function emailAuthRequest<T>(action: string, body?: unknown, requestId = authRequestId()): Promise<T> {
  if (!['capabilities', 'email-code', 'reset-code', 'reset-password', 'register', 'login', 'session', 'exchange', 'logout', 'appeal', 'feedback'].includes(action))
    throw new ApiError('invalid_path', '认证操作不存在。');
  if (body !== undefined && !window.isSecureContext && !insecureHttpAuth)
    throw authFailure(action, 'https', requestId, new ApiError('https_required', '邮箱认证需要 HTTPS 安全连接，请使用安全访问地址。'));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    let response: Response;
    try {
      response = await playerFetch(appPath('/api/v1/auth/' + action), {
        method: body === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'X-Auth-Request-Id': requestId, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(action === 'logout' ? browserSessionHeaders() : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal,
      });
    } catch {
      throw authFailure(action, controller.signal.aborted ? 'timeout' : 'network', requestId, new ApiError('connection_error',
        controller.signal.aborted ? '认证请求等待超时，结果尚未确认；已填写内容仍保留。' : '网络连接失败，请稍后重试；已填写内容仍保留。'));
    }
    // Read and parse separately: an interrupted body is different from an HTML/invalid JSON response.
    let text: string;
    try { text = await response.text(); }
    catch {
      throw authFailure(action, controller.signal.aborted ? 'timeout' : 'read', requestId,
        new ApiError('auth_response_interrupted', '认证响应未完整收到，结果尚未确认；已填写内容仍保留。', response.status));
    }
    let result: any;
    try { result = JSON.parse(text); }
    catch {
      throw authFailure(action, 'json', requestId, new ApiError('auth_invalid_json', '认证响应格式异常，结果尚未确认；请将诊断信息反馈给客服。', response.status));
    }
    if (!response.ok) {
      const detail = result?.error && typeof result.error === 'object' && !Array.isArray(result.error) ? result.error : {};
      if (action === 'session' && response.status === 401 && detail.code === 'session_expired')
        window.dispatchEvent(new CustomEvent('xyuno-session-restore-expired', { detail: detail.expired_cookie === true }));
      throw authFailure(action, 'rejected', requestId, new ApiError(typeof detail.code === 'string' ? detail.code : 'auth_unavailable',
        typeof detail.message === 'string' && detail.message ? detail.message : '认证请求未通过，请稍后重试。', response.status, detail));
    }
    const object = result && typeof result === 'object' && !Array.isArray(result);
    const session = ['login', 'register', 'session', 'exchange', 'appeal'].includes(action);
    const valid = object && (session
      ? typeof result.account_id === 'string' && !!result.account_id && typeof result.csrf_token === 'string' && !!result.csrf_token
      : action === 'capabilities' ? typeof result.email === 'boolean'
      : action === 'feedback' ? typeof result.id === 'string' && result.id.startsWith('ticket_')
      : action === 'reset-password' ? result.password_reset === true
      : action === 'email-code' || action === 'reset-code' ? Number.isFinite(result.retry_after) && result.retry_after >= 0 && typeof result.message === 'string'
      : result.logged_out === true);
    if (!valid) throw authFailure(action, 'payload', requestId,
      new ApiError('auth_invalid_payload', '认证响应缺少必要信息，结果尚未确认；请将诊断信息反馈给客服。', response.status));
    if (action === 'capabilities') insecureHttpAuth = result.insecure_http === true;
    return result as T;
  } finally { clearTimeout(timer); }
}
