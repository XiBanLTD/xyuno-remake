import { supportReplyText } from '../../../../packages/contracts/runtime/support-reply.mjs';

type Line = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  status?: string;
  attachments: unknown[];
};

export function supportHistory(messages: Line[], current: string): string[] {
  const history: string[] = [];
  let used = 0;
  for (let i = messages.findIndex(item => item.id === current); i >= 0 && history.length < 100; i--) {
    const item = messages[i];
    if (item.role === 'system' ||
        (item.role === 'user' && item.id !== current && item.status !== 'sent')) continue;
    const line = (item.role === 'assistant' ? '客服：' : '用户：') + item.text +
      (item.attachments.length
        ? `\n[附有${item.attachments.length}张截图，仅供工单使用，尚未进行图片识别]`
        : '');
    if (used + line.length > 10000) break;
    history.unshift(line);
    used += line.length;
  }
  if (!history.length) throw new Error('客服问题过长，请缩短后发送。');
  return history;
}

function ended(message: string): never {
  throw Object.assign(new Error(message), { terminal: true });
}

function unavailable(message: string): never {
  throw Object.assign(new Error(message), { lookupUnavailable: true });
}

/**
 * v1 runs the assistant as a durable task: POST registers it once per key and answers with the task, and the same key reads it back
 * from `/requests/:key`. `waiting` marks a task that is still being worked on; it is not an end and not an unknown result.
 */
export async function assistantReply(response: Response, lookup: boolean): Promise<string> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = data?.error?.code;
    if (lookup) {
      if (code === 'not_found' || code === 'request_not_found')
        unavailable('暂未查到原请求，请稍后再查询。');
      if ([404, 405, 501].includes(response.status))
        unavailable('当前服务暂不支持查询，未重新发送问题。');
      if ([401, 403].includes(response.status))
        unavailable('当前登录或权限无法查询原请求。');
      throw new Error('暂时无法查询原请求，请稍后再试。');
    }
    if (code === 'configuration_not_allowed' || code === 'configuration_unavailable')
      ended('当前应用配置不可用，请刷新页面后再试。');
    if (code === 'inference_capacity') ended('小助手暂时繁忙，请稍后再试。');
    if (response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status))
      ended(data?.error?.message || '小助手暂时无法回复。');
    throw new Error('未能确认本次回复，请查询原请求结果。');
  }
  const state = data?.task_status || data?.status;
  if (['failed', 'cancelled', 'expired'].includes(state))
    ended(data?.error?.message || '本次请求已结束，未取得回复。');
  if (['queued', 'pending', 'running', 'awaiting_upstream'].includes(state))
    throw Object.assign(new Error('小助手仍在处理，请稍后查询结果。'), { waiting: true });
  if (state !== 'completed') unavailable('原请求结果尚未确认，请稍后查询。');
  const reply = supportReplyText(data?.result?.text);
  if (reply) return reply;
  ended('原请求已完成，但没有可取回的回复正文。');
}
/** Reads the task again until it is no longer waiting; the caller's signal ends the wait without ending the task. */
export async function awaitAssistantReply(read: () => Promise<Response>, signal: AbortSignal, pause = 1000): Promise<string> {
  for (;;) {
    try { return await assistantReply(await read(), true); }
    catch (error) {
      if (!(error as { waiting?: boolean }).waiting) throw error;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, pause);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
  }
}
