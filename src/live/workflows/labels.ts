export const actionNames: Record<string, string> = {
  reject: "驳回本轮内容", release: "发放生成结果", publish: "发布作品", none: "仅记录结论", hide: "下架作品或隐藏内容",
  suspend: "停用账号", hide_suspend: "下架内容并停用账号", reject_review: "驳回待审作品",
};
export const conclusionNames: Record<string, string> = {
  approved: "审核通过", rejected: "审核驳回", upheld: "举报成立", dismissed: "举报不成立",
};
export const targetNames: Record<string, string> = {
  publication: "作品", post: "帖子", comment: "评论", account: "账号", user: "用户", message: "消息",
};
