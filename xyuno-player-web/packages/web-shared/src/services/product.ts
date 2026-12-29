import { businessClient, uid } from '../store';
import { appPath } from '../paths';

export type ProductRow = Record<string, any>;
export async function productRequest(
  path: string,
  method = 'GET',
  body?: unknown,
  requestId?: string,
): Promise<any> {
  const client = businessClient();
  if (!client) throw new Error('请先登录。若已登录，请重新登录后重试。');
  if (method === 'GET') return client.read(path);
  return client.write(path, method, body ?? {}, requestId);
}

const pendingAdminWrites = new Map<string, string>();
export async function productAdmin(
  token: string,
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const writeKey =
    method === 'GET' ? '' : JSON.stringify([token.trim(), path, method, body]);
  const requestId = writeKey
    ? pendingAdminWrites.get(writeKey) || uid()
    : '';
  if (writeKey) pendingAdminWrites.set(writeKey, requestId);
  const signal = AbortSignal.timeout(30000);
  let response: Response;
  try {
    response = await fetch(appPath('/admin/v1/' + path), {
      method,
      headers: {
        Authorization: 'Bearer ' + token.trim(),
        'Content-Type': 'application/json',
        ...(requestId ? { 'Idempotency-Key': requestId } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError'))
      throw new Error('管理请求超时，请稍后重试。');
    throw new Error('管理请求暂时无法连接，请检查网络后重试。');
  }
  let result: any;
  try {
    result = await response.json();
  } catch {
    // Fetch resolves at the headers; the same deadline still covers the body.
    if (signal.aborted)
      throw new Error('管理请求超时，请稍后重试。');
    throw new Error('管理服务返回了无法读取的结果，请稍后重试。');
  }
  // An unknown result keeps the same request identity for an explicit retry.
  if (
    writeKey &&
    (response.ok ||
      (response.status >= 400 &&
        response.status < 500 &&
        ![408, 409, 429].includes(response.status)))
  )
    pendingAdminWrites.delete(writeKey);
  if (!response.ok) {
    const issue = result?.error;
    const reasons: Record<string, string> = {
      pool_acquire_timeout: '等待业务数据库连接超时（连接池未能及时提供连接）',
      connection_unavailable: '无法连接业务数据库',
      resource_busy: '数据库资源繁忙或事务冲突',
    };
    const code = typeof issue?.code === 'string' && /^[a-z0-9_]{1,64}$/.test(issue.code) ? issue.code : '';
    const stage = ['connect','initialize','transaction','query'].includes(issue?.phase) ? issue.phase : '';
    const state = /^[0-9A-Z]{5}$/.test(issue?.sql_state ?? '') ? issue.sql_state : '';
    const reason = code === 'database_unavailable' && Object.hasOwn(reasons, issue.reason) ? reasons[issue.reason] : '';
    throw new Error(`${reason || issue?.message || '管理操作失败'}（${['HTTP ' + response.status, code, stage, state].filter(Boolean).join(' / ')}）`);
  }
  return result;
}

export const productPages = new Set([
  'moments',
  'likesCollect',
  'newFollows',
  'commentsAt',
  'sysMessages',
  'msgAdd',
  'socialChat',
  'support',
  'supportChat',
  'supportTickets',
  'activityCenter',
  'points',
  'membership',
  'inviteReward',
  'withdrawal',
  'dressingStore',
  'creatorApply',
  'cardReport',
  'authorBlock',
  'youthMode',
  'voiceLib',
  'historyShare',
]);
