// v1 没有对应接口的功能：true 为可用，false 为入口隐藏、不发请求。1-8 汇总为完整清单并逐项测试。
export const v1Features = {
  // v1 的 GET /catalog/works 不认 following=1，会把全站作品当作"关注"返回。
  followFeed: false,
  // v1 没有 POST /card/import（角色卡 JSON/PNG/XML 导入）。
  importCard: false,
  // v1 没有 GET /creator/center（创作者收益）与 GET /creator/works/:id/analysis（作品数据分析）。
  creatorCenter: false,
  workAnalysis: false,
  // v1 的回合接口没有 replace_message_id（改写已发出的玩家消息）与 input.prompt_hint（指令助手）；回溯后重发可达到同样效果。
  rewriteMessage: false,
  readerCommands: false,
  // v1 的客服与举报接口只收 subject/text/attachments 与 target_type/target_id/reason。
  // card_snapshot（美化反馈）、charge_entry_id（消耗疑问）、小助手（/support/assistant）、未登录反馈在 v1 没有对应字段或接口。
  sandboxFeedback: false,
  chargeQuestion: false,
  supportAssistant: false,
  // v1 没有 /badges 与 /commerce/notices/claim（系统通知发奖），逐条已读（/social/events/read-items）改为按类别已读。
  badges: false,
  noticeClaim: false,
  // 好友邀请码只能在注册时绑定（v1 的注册没有 friend_code，批 2 的 B3）；邀请页的一键领取（claim all）也不是 v1 的接口形状。
  inviteReward: false,
} as const;
/**
 * v1 没有对应接口的整页入口（v1023 路由表里标 deferred，深链进入显示"暂未开放"，不发请求）。
 * 钱包与电量明细在批 2 已开放；充电中心与充电记录要等支付（批 3）。按钮级的入口见上面的 v1Features。V4 本来就列为 v2 的页面（动态、好友与真人聊天、青少年模式、装扮商城、提现、活动中心）不在此列。
 */
export const v1DeferredPages = ['workAnalysis', 'charging', 'chargingOrders', 'inviteReward'] as const;
