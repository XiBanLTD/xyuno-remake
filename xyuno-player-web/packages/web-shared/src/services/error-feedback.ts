// Errors presented by the persistent save banner must not also become page
// alerts or transient notifications. Track the actual failure, not its wording.
const saveFailures = new WeakSet<object>();

export function isUpstreamCongestion(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'code' in value
    && value.code === 'upstream_congested';
}

export function isConversationUnavailable(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'code' in value
    && ['invalid_presentation', 'work_unavailable'].includes(String(value.code));
}

export function ownSaveFailure(value: unknown): Error {
  const error = value instanceof Error ? value : new Error(String(value));
  saveFailures.add(error);
  return error;
}

export function isSaveFailure(value: unknown): boolean {
  return typeof value === 'object' && value !== null && saveFailures.has(value);
}

export function operationError(value: unknown, fallback = '操作失败，请重试。'): string {
  if (isSaveFailure(value)) return '';
  if (errorCode(value)==='timed_balance_limit') return '限时电量将超过持有上限，请先使用部分电量再领取。';
  if (errorCode(value)==='timed_free_unavailable') return '当前没有可使用限时免费电量的模型，请稍后再领取。';
  return value instanceof Error ? value.message || fallback : fallback;
}

type SessionUiArea = 'settings' | 'context' | 'memory' | 'model';

function errorCode(value: unknown): string {
  return value && typeof value === 'object' && typeof (value as { code?: unknown }).code === 'string'
    ? String((value as { code: string }).code)
    : '';
}

/**
 * Convert service and transport failures used by the conversation settings
 * surfaces into a short next step. The original value remains available to
 * the console for diagnosis, while internal provider/database wording never
 * becomes reader-facing copy.
 */
export function sessionUiError(
  value: unknown,
  area: SessionUiArea = 'settings',
): string {
  if (isSaveFailure(value)) return '';
  const code = errorCode(value);
  const labels: Record<SessionUiArea, string> = {
    settings: '会话设置',
    context: '上下文设置',
    memory: '会话记忆',
    model: '会话模型',
  };
  const label = labels[area];
  const copy: Record<string, string> = {
    connection_error: `网络连接中断，${label}暂时无法完成。恢复网络后再试。`,
    invalid_response: `${label}服务返回的信息不完整，请稍后重试。`,
    request_failed: `${label}暂时无法完成，请稍后重试。`,
    revision_conflict: '会话已在其他窗口更新，请重新打开设置后再试。',
    stale_revision: '会话已在其他窗口更新，请重新打开设置后再试。',
    not_found: area === 'memory' ? '这条记忆可能已被删除，请重新读取后再试。' : '当前会话已不存在，请返回会话列表后重新打开。',
    unauthorized: '账号连接已变化，请重新登录后再试。',
    forbidden: '当前账号没有权限修改这项设置，请重新登录后再试。',
    account_unavailable: '当前账号暂时不可用，请重新登录后再试。',
    conversation_busy: '当前回复仍在处理中，请等它完成后再修改设置。',
    task_pending: '当前回复仍在处理中，请等它完成后再修改设置。',
    context_input_too_large: '当前上下文太长，请减少历史消息或角色设定后再试。',
    context_length_exceeded: '当前上下文太长，请减少历史消息或角色设定后再试。',
    model_not_available: '当前模型已下架或暂不可用，请选择其他模型。',
    chat_price_unavailable: '当前模型已下架或暂不可用，请选择其他模型。',
    invalid_model: '模型列表已变化，请重新选择模型。',
    model_not_found: '当前模型已不可用，请重新打开模型列表后选择其他模型。',
    model_unavailable: '当前模型暂时不可用，请重新打开模型列表后选择其他模型。',
    agent_route_unmapped: '当前模型还没有可用路线，请重新选择其他模型。',
    configuration_unavailable: '模型配置暂时无法读取，请稍后重新打开模型设置。',
    control_unavailable: '模型配置暂时无法读取，请稍后重新打开模型设置。',
    database_unavailable: `${label}暂时无法读取，请稍后重试。`,
    gateway_unavailable: `${label}暂时无法连接，请稍后重试。`,
    cancelled: '操作已停止，当前修改尚未保存。',
  };
  if (typeof console !== 'undefined' && typeof console.error === 'function' && value) {
    console.error(`[xyuno.${area}]`, value);
  }
  if (copy[code]) return copy[code];

  const raw = value instanceof Error ? value.message : '';
  // Local policy validation is safe to make actionable after translating its
  // field names. Unknown provider or database text still uses the fallback.
  if (area === 'context' && /contextPolicy|recentMessages|recentTurns|compressionTrigger|compressionTarget/.test(raw)) {
    return raw
      .replaceAll('contextPolicy', '上下文设置')
      .replaceAll('recentMessages', '带入消息数')
      .replaceAll('recentTurns', '保留最近轮数')
      .replaceAll('compressionTrigger', '开始压缩比例')
      .replaceAll('compressionTarget', '压缩后目标');
  }
  if (/会话已更新|版本冲突|revision/i.test(raw))
    return '会话已在其他窗口更新，请重新打开设置后再试。';
  if (/网络|连接中断|连接失败|network|connection/i.test(raw))
    return `网络连接中断，${label}暂时无法完成。恢复网络后再试。`;
  if (area === 'model' && /模型|route|model/i.test(raw))
    return '当前模型暂时不可用，请重新打开模型列表后选择其他模型。';
  const fallback = area === 'memory'
    ? '会话记忆暂时无法完成，请检查后重试。'
    : area === 'model'
      ? '会话模型暂时无法完成，请重新选择后重试。'
      : area === 'context'
        ? '上下文设置暂时无法完成，请检查数值后重试。'
        : '会话设置暂时无法完成，请稍后重试。';
  return fallback;
}

export function pointAdjustmentLabel(kind:string) {
  return ({
    merchant_refund_hold:'原路退款锁定电量',
    merchant_refund_settle:'原路退款核销电量',
    merchant_refund_release:'原路退款释放锁定',
    refund_reclaim:'渠道退款回收充值电量',
    refund_restore:'渠道撤销退款返还电量',
    refund_release:'退款订单收回已释放的预留',
    refund_reverse_offset:'误扣返还用于纠正退款待补',
    shortfall_payment:'充值电量补足退款差额',
    shortfall_return:'取消已记账的差额补足',
    point_expiry:'限时电量到期',
    timed_reward_reclaim:'限时奖励冲正',
    membership_reclaim:'会员奖励退款冲正',
    membership_restore:'会员奖励退款撤销',
  } as Record<string,string>)[kind]??'充值退款账务调整';
}
