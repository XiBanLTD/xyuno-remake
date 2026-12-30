// v1 的 GET /growth/invite 把待领取合计放在 pending 里，被邀请人行没有 status；邀请页按 V4 的字段读，这里转成同一形状。
type Row = Record<string, any>;
type Rewards = { conversation_reward?: number | string };
/** 一条邀请的状态：对话奖励已领、可领、等待首次有效对话，或这次邀请没有对话奖励。 */
export function inviteStatus(row: Row): 'claimed' | 'ready' | 'waiting' | 'unavailable' {
  const rewards = (row.reward_snapshot ?? {}) as Rewards;
  if (!Number(rewards.conversation_reward ?? 0)) return 'unavailable';
  if (row.conversation_claimed_at) return 'claimed';
  return row.conversation_completed ? 'ready' : 'waiting';
}
export function inviteView(result: Row): Row {
  const pending = (result.pending ?? {}) as Row;
  const invitations = result.invitations as Row | undefined;
  return {
    ...result,
    claimable_amount: pending.claimable_amount ?? '0',
    claimable_count: pending.claimable_count ?? 0,
    registration_pending: pending.registration_pending ?? '0',
    ...(invitations ? { invitations: { ...invitations, items: (invitations.items ?? []).map((row: Row) => ({ ...row, status: inviteStatus(row) })) } } : {}),
  };
}
