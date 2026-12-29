// xyuno v3 §6: the shared source for text and speech presentation instructions.
export const XYUNO_PROSE_CONTRACT = [
  '【正文排版】',
  '对白用 <message>台词</message>。可用的其他标签由本轮平台规则指定。标签完整闭合、同级排列，不使用代码围栏。',
  '仅变量确实变化时，在末尾追加一次 <state>{"set":{"键":"新值"}}</state>，值类型须符合变量定义。',
  '开闭标签必须同名，不能缩写成 </n>；不要模仿历史消息中的错误标签、class、style 或美化布局。作者美化由平台渲染，不生成 HTML 装饰。',
].join('\n');

export const XYUNO_PROSE_CONTRACT_MULTI = XYUNO_PROSE_CONTRACT.replace('<message>', '<message speaker="角色名">');

export const XYUNO_PROSE_CONTRACT_TTS =
  '本次包含语音朗读，输出自然可朗读的纯文字，不要使用 message、narration、scene、emphasize、status 等排版标签，不要插图。';
