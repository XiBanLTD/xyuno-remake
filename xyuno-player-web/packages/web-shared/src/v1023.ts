/**
 * Product-facing capability policy for the v1023 client.
 *
 * The route list is intentionally kept separate from route rendering.  A
 * route can remain available for migration/deep links while the navigation
 * and capability response tell the client whether it is a v1 or v2 feature.
 * This avoids deleting old workspaces while preventing unfinished controls
 * from looking like supported product features.
 */
export type V1023Availability = 'v1' | 'v2' | 'deferred' | 'internal';

export type V1023Capability = {
  availability: V1023Availability;
  label: string;
  reason?: string;
};

export const V1023_VERSION = '1023';

export const v1023Routes: Record<string, V1023Capability> = {
  splash: { availability: 'v1', label: '启动页' },
  login: { availability: 'v1', label: '邮箱登录' },
  homeCore: { availability: 'v1', label: '首页' },
  follow: { availability: 'v1', label: '关注' },
  shelf: { availability: 'v1', label: '卡册' },
  favorites: { availability: 'v1', label: '赞过' },
  history: { availability: 'v1', label: '历史' },
  messages: { availability: 'v1', label: '消息' },
  search: { availability: 'v1', label: '搜索' },
  discover: { availability: 'v1', label: '发现' },
  cardDetail: { availability: 'v1', label: '角色详情' },
  authorProfile: { availability: 'v1', label: '作者主页' },
  myCreation: { availability: 'v1', label: '创作' },
  workAnalysis: { availability: 'deferred', label: '作品数据分析', reason: 'v1 暂无作品数据分析接口。' },
  createSelect: { availability: 'v1', label: '创建方式' },
  createSimple: { availability: 'v1', label: '简易创建' },
  createAI: { availability: 'v1', label: '随便聊聊' },
  createProBasic: { availability: 'v1', label: '高级创建' },
  createPro: { availability: 'v1', label: '高级创建' },
  publishCheck: { availability: 'v1', label: '发布审核' },
  creatorApply: { availability: 'v1', label: '创作者申请' },
  cardReport: { availability: 'v1', label: '举报作品' },
  portraitLib: { availability: 'v1', label: '图片素材' },
  chatRoom: { availability: 'v1', label: '角色对话' },
  crMenu: { availability: 'v1', label: '会话菜单' },
  crResay: { availability: 'v1', label: '重新回复' },
  crRollback: { availability: 'v1', label: '回溯会话' },
  chatPlus: { availability: 'v1', label: '会话扩展' },
  chatSettings: { availability: 'v1', label: '会话设置' },
  masks: { availability: 'v1', label: '身份面具' },
  memories: { availability: 'v1', label: '会话记忆' },
  settings: { availability: 'v1', label: '设置' },
  themeStyle: { availability: 'v1', label: '外观' },
  toneCustom: { availability: 'v1', label: '随心调' },
  voiceLib: { availability: 'deferred', label: '音色库' },
  createProStory: { availability: 'v1', label: '故事设定' },
  createProSetting: { availability: 'v1', label: '角色设定' },
  createProModel: { availability: 'v1', label: '高级设定' },
  msgAdd: { availability: 'v2', label: '添加好友' },
  socialChat: { availability: 'v2', label: '真人会话' },
  activityCenter: { availability: 'v2', label: '活动' },
  storyCreate: { availability: 'v2', label: '故事创建', reason: '故事互动暂列 v2。' },
  novelSquare: { availability: 'v2', label: '互动小说', reason: '互动小说暂列 v2。' },
  novelDetail: { availability: 'v2', label: '故事详情', reason: '故事互动暂列 v2。' },
  reader: { availability: 'v2', label: '故事阅读', reason: '故事互动暂列 v2。' },
  readerMenu: { availability: 'v2', label: '故事菜单', reason: '故事互动暂列 v2。' },
  editor: { availability: 'v2', label: '章节编辑', reason: '故事创建暂列 v2。' },
  castManage: { availability: 'v2', label: '参演角色', reason: '故事创建暂列 v2。' },
  usage: { availability: 'internal', label: '使用记录', reason: '用量属于运营侧信息，暂不向普通用户展示。' },
  internalProfile: { availability: 'internal', label: '内部画像', reason: '内部画像不作为普通用户导航入口。' },
  modelManage: { availability: 'internal', label: '模型管理', reason: '模型路由由平台配置。' },
  // Runtime authentication availability comes from /api/v1/auth/capabilities.
  register: { availability: 'v1', label: '邮箱注册' },
  forgot: { availability: 'v1', label: '密码找回' },
  identity: { availability: 'deferred', label: '实名认证' },
  points: { availability: 'v2', label: '积分', reason: '正式商业化暂列 v2。' },
  membership: { availability: 'v2', label: '会员', reason: '正式商业化暂列 v2。' },
  inviteReward: { availability: 'deferred', label: '邀请奖励', reason: 'v1 的注册没有好友邀请码，邀请绑定在批 2。' },
  withdrawal: { availability: 'v2', label: '提现', reason: '正式资金渠道尚未接入。' },
  dressingStore: { availability: 'v2', label: '装扮商城', reason: '商业化暂列 v2。' },
  moments: { availability: 'v2', label: '动态', reason: '朋友圈发布暂列 v2。' },
  // V4 的积分中心：四类电量余额、充值与会员订单、电量明细（/wallet/*、/points/*），v1 没有这些接口。v1 的沙箱钱包在 points、membership。
  wallet: { availability: 'deferred', label: '钱包', reason: 'v1 暂无四类电量余额与积分中心接口。' },
  charging: { availability: 'deferred', label: '充电中心', reason: 'v1 暂无充值与会员订单接口。' },
  chargingOrders: { availability: 'deferred', label: '充电记录', reason: 'v1 暂无充值订单接口。' },
  walletLedger: { availability: 'deferred', label: '电量明细', reason: 'v1 暂无电量明细接口。' },
  youthMode: { availability: 'v2', label: '青少年模式', reason: '监护能力暂列 v2。' },
};

export function v1023Capability(page: string): V1023Capability {
  return v1023Routes[page] || {
    availability: 'v1',
    label: page,
  };
}

export function isV1023Visible(page: string): boolean {
  return ['v1'].includes(v1023Capability(page).availability);
}

export function routeAvailable(page: string, capabilities: any): boolean {
  if (page === 'points' || page === 'membership') return capabilities?.business?.payments?.available === true;
  const deferred = capabilities?.v1023?.deferred_routes;
  return isV1023Visible(page) && (!Array.isArray(deferred) || !deferred.includes(page));
}

export function v1023CapabilityResponse() {
  return {
    version: V1023_VERSION,
    routes: Object.fromEntries(
      Object.entries(v1023Routes).map(([id, capability]) => [id, capability]),
    ),
    auth: { mode: 'sk', email: false, password_reset: false, identity_verification: false },
    default_text_mode: 'non_streaming',
    deferred: Object.entries(v1023Routes)
      .filter(([, capability]) => capability.availability !== 'v1')
      .map(([id, capability]) => ({ id, ...capability })),
  };
}
