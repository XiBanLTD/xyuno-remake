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

export async function assistantReply(response: Response, lookup: boolean): Promise<string> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = data?.error?.code;
    if (lookup) {
      if (code === 'support_origin_unverified')
        unavailable('原请求缺少应用或配置记录，无法可靠取回回复。');
      if (code === 'request_not_found' || code === 'support_request_not_found')
        unavailable('暂未查到原请求，请稍后再查询。');
      if ([404, 405, 501].includes(response.status))
        unavailable('当前服务暂不支持查询，未重新发送问题。');
      if ([401, 403].includes(response.status) || code === 'configuration_not_allowed')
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
  if (lookup) {
    if (['failed', 'cancelled', 'expired'].includes(data?.status))
      ended('本次请求已结束，未取得回复。');
    if (['running', 'queued'].includes(data?.status))
      throw new Error('小助手仍在处理，请稍后查询结果。');
    if (data?.status !== 'completed') unavailable('原请求结果尚未确认，请稍后查询。');
  }
  const reply = supportReplyText(data?.reply);
  if (reply) return reply;
  if (lookup || typeof data?.reply === 'string') ended('原请求已完成，但没有可取回的回复正文。');
  throw new Error('未收到完整回复，请查询原请求结果。');
}
