import { effectScope, watch } from 'vue';
import { businessClient, app, uid } from '../store';
import { appPath } from '../paths';
import { usesBrowserSession } from './browser-session';

export type ProductRow = Record<string, any>;
export async function productRequest(
  path: string,
  method = 'GET',
  body?: unknown,
  requestId?: string,
): Promise<any> {
  const client = businessClient();
  if (!client) throw new Error('请先连接 SK；若已连接，请重新连接后重试。');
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
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError')
      throw new Error('管理请求超时，请稍后重试。');
    throw new Error('管理请求暂时无法连接，请检查网络后重试。');
  }
  let result: any;
  try {
    result = await response.json();
  } catch {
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
  if (!response.ok) throw new Error(result.error?.message || '管理操作失败');
  return result;
}

type EventSubscriber = (event: ProductRow) => void;
let productEvents: { key: string; listeners: Set<EventSubscriber>; close: () => void } | undefined;

/** Components in one tab share the account's cursor and transport. */
export function openProductEvents(onEvent: EventSubscriber) {
  const key = app.key;
  if (!key) return () => {};
  if (productEvents && productEvents.key !== key) { productEvents.close(); productEvents = undefined; }
  if (!productEvents) {
    const listeners = new Set<EventSubscriber>();
    let active = true, socket: WebSocket | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    let cursor = 0, delay = 1000;
    const current = () => active && key === app.key;
    const connect = () => {
      if (!current() || document.visibilityState === 'hidden' || socket) return;
      const url = new URL(appPath('/api/v1/social/ws'), location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const opened = new WebSocket(url, 'xinban.social.v1');
      socket = opened;
      opened.onopen = () => {
        if (!current() || socket !== opened) { opened.close(); return; }
        opened.send(JSON.stringify({ type: 'authenticate',
          ...(usesBrowserSession(key) ? {} : { api_key: key }), after_seq: cursor }));
      };
      opened.onmessage = ({ data }) => {
        if (!current() || socket !== opened) return;
        let event: ProductRow;
        try { event = JSON.parse(data); } catch { return; }
        if (event.type === 'session.ready') delay = 1000;
        if (event.type !== 'social.event') return;
        const seq = Number(event.seq);
        if (!Number.isSafeInteger(seq) || seq <= cursor) return;
        cursor = seq;
        // A response already in flight may predate this committed event. Start
        // one fresh read shared by all subscribers instead of reusing that one.
        businessClient()?.invalidateInbox();
        for (const listener of [...listeners]) {
          if (!current()) break;
          try { listener(event); } catch { /* Other components must still receive the wake-up. */ }
        }
      };
      opened.onclose = () => {
        if (socket !== opened) return;
        socket = undefined;
        if (current() && document.visibilityState !== 'hidden') {
          timer = setTimeout(connect, delay + Math.random() * 500);
          delay = Math.min(30000, delay * 2);
        }
      };
    };
    const visibility = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') {
        const previous = socket; socket = undefined; previous?.close();
      } else { delay = 1000; connect(); }
    };
    // The shared transport outlives the component that first subscribed.
    const scope = effectScope(true);
    scope.run(() => watch(() => app.key, () => {
      if (key !== app.key) { shared.close(); if (productEvents === shared) productEvents = undefined; }
    }, { flush: 'sync' }));
    const shared = { key, listeners, close: () => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      scope.stop();
      document.removeEventListener('visibilitychange', visibility);
      const previous = socket; socket = undefined; previous?.close();
      listeners.clear();
    } };
    productEvents = shared;
    document.addEventListener('visibilitychange', visibility);
    connect();
  }
  const shared = productEvents;
  shared.listeners.add(onEvent);
  return () => {
    shared.listeners.delete(onEvent);
    if (!shared.listeners.size) { shared.close(); if (productEvents === shared) productEvents = undefined; }
  };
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
