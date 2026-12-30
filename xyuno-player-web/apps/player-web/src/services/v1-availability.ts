// v1 没有对应接口的功能：true 为可用，false 为入口隐藏、不发请求。1-8 汇总为完整清单并逐项测试。
export const v1Features = {
  // v1 的 GET /catalog/works 不认 following=1，会把全站作品当作"关注"返回。
  followFeed: false,
  // 批 6：v1 有 POST /card/import（JSON 体、base64 文件，试运行加保存）。只导入文字字段，展示标记、样式、小剧场与外链图片不导入。
  importCard: true,
  // v1 的回合接口没有 replace_message_id（改写已发出的玩家消息）与 input.prompt_hint（指令助手）；回溯后重发可达到同样效果。
  rewriteMessage: false,
  readerCommands: false,
  // v1 的客服与举报接口只收 subject/text/attachments 与 target_type/target_id/reason。
  // card_snapshot（美化反馈）、charge_entry_id（消耗疑问）、未登录反馈在 v1 没有对应字段或接口。
  sandboxFeedback: false,
  chargeQuestion: false,
  // 批 6：小助手（POST /support/assistant，持久任务，同键只登记一次，经 /requests/:key 读回）。
  supportAssistant: true,
  // 批 5 已开放，不再有开关：创作者收益与创作者中心（/creator/center）、作品数据分析（/creator/works/:id/analysis）。
  // 批 4 已开放，不再有开关：徽章（/badges）、系统通知领奖（/commerce/notices/claim）、逐条已读（/social/events/read-items）、评论回复与点赞、客服附件按消息读取。
  // 好友邀请：注册时选填好友码（friend_code）、邀请页读 /growth/invite、一键领取 POST /growth/invite/claim {all:true}（批 2 的 B3，批 3 接入玩家端）。
  inviteReward: true,
} as const;
/**
 * v1 没有对应接口的整页入口（v1023 路由表里标 deferred，深链进入显示"暂未开放"，不发请求）。
 * 钱包、电量明细在批 2 开放，充电中心、充电记录与邀请奖励在批 3 开放，作品数据分析在批 5 开放，现在清单为空。按钮级的入口见上面的 v1Features。V4 本来就列为 v2 的页面（动态、好友与真人聊天、青少年模式、装扮商城、提现、活动中心）不在此列。
 */
export const v1DeferredPages = [] as readonly string[];
