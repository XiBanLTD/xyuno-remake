// v1 没有对应接口的功能：true 为可用，false 为入口隐藏、不发请求。1-8 汇总为完整清单并逐项测试。
export const v1Features = {
  // v1 的 GET /catalog/works 不认 following=1，会把全站作品当作"关注"返回。
  followFeed: false,
  // v1 没有 POST /card/import（角色卡 JSON/PNG/XML 导入）。
  importCard: false,
  // v1 没有 GET /creator/center（创作者收益）与 GET /creator/works/:id/analysis（作品数据分析）。
  creatorCenter: false,
  workAnalysis: false,
} as const;
