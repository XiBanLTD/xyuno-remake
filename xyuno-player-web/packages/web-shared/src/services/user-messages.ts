const fieldLabels: Record<string,string> = {
  maxInput: '单次输入上限', recentMessages: '带入消息数', summaryTrigger: '历史摘要触发点',
  authorNote: '作者的话', supportingRoles: '配角', characterName: '角色名称',
  plotRules: '故事走向', replyStyle: '回复风格', outputRules: '输出规范',
  storyTitle: '故事名称', name: '名称',
};

export function authoringError(message: string) {
  return message.replaceAll('玩家name','玩家名称').replaceAll('玩家description','玩家初始设定')
    .replace(/\b[A-Za-z]+\b/g, word => fieldLabels[word] ?? word);
}

export const generationErrors = {
  inspiration: '当前网络不稳定，请重试～ [NET-012]',
  polish: '当前网络不稳定，请重试～ [NET-014]',
  version: '新版本没生成出来，请重试。',
  hint: '当前网络不稳定，请重试～ [NET-013]',
};
