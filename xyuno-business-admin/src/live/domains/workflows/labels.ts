export const actionNames: Record<string, string> = {
  grant_credit: "发放沙箱积分", resolve: "处理客服工单并通知用户", approve: "授予创作者资格", reject: "驳回本轮提交", release: "发放生成结果", publish: "发布作品", none: "仅记录结论", hide: "下架作品或隐藏内容",
  suspend: "停用账号", hide_suspend: "下架内容并停用账号", reject_review: "驳回待审作品",
};
export const conclusionNames: Record<string, string> = {
  approved: "审核通过", rejected: "审核驳回", upheld: "举报成立", dismissed: "举报不成立",
};
export const targetNames: Record<string, string> = {
  publication: "作品", post: "帖子", comment: "评论", account: "账号", user: "用户", message: "消息",
};
