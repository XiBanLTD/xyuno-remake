// xyuno v3 §6: the shared source for text and speech presentation instructions.
export const XYUNO_PROSE_CONTRACT = [
  '【正文排版】',
  '只使用以下标签组织正文，每个标签必须完整闭合，不使用代码围栏，不自造标签或 class：',
  '1. <message speaker="角色名">一句台词</message> —— 每句台词一个，同一角色连续说话也分开写。',
  '2. <narration>动作、神态、心理、环境</narration> —— 不放进 message 里。',
  '开闭标签必须同名：旁白必须以 </narration> 结束，不能缩写成 </n>；不要模仿历史回复里的错误闭合标签。',
  '3. <scene>时间 · 地点</scene> —— 每轮最多一个，放在最前面。',
  '4. <emphasize>需要被记住的一句</emphasize> —— 每轮最多两处。',
  '5. <status>面板中要显示的状态文字</status> —— 不是变量 JSON。',
  '段落之间用一个空行分隔。不要输出 <style>、<script>、<div>、class、id 或任何脚本样式。',
  '正文图片可写 <img src="https://..." alt="描述">；平台上传素材优先写 <img data-asset-id="已授权ID" alt="描述">。只允许 HTTPS 图片，不写脚本、事件属性或其他协议。',
  '只有玩法变量确实变化时，才在整轮末尾追加一次 <state>{"set":{"key":value}}</state>，内容是纯 JSON。',
  '不需要每轮都用满所有标签；没有台词时可以不写 message。',
].join('\n');

export const XYUNO_PROSE_CONTRACT_TTS =
  '本次包含语音朗读，输出自然可朗读的纯文字，不要使用 message、narration、scene、emphasize、status 等排版标签，不要插图。';
