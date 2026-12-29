export const authoringCopy = {
  persona: '例如：林舟是夜班值守员，遇事先看表。乘客问起停运的旧线时，他总会放下手里的报纸，把话题岔开。',
  opening: `可以直接写：站台的灯亮了。林舟朝你招手：“这次要去哪一站？”
也可以分开写：<narration>站台的灯亮了。</narration><message>这次要去哪一站？</message>
全旁白：<narration>雨水漫过台阶。</narration>
对白先行：<message>是你？</message><narration>她放下了书。</narration>`,
  showcase: '例如，先写一段车站简介，再用折叠卡介绍人物：\n<details><summary>值班员档案</summary><p>林舟，负责末班车检票。</p></details>',
  before: '例如，在对白前显示地点和天气。若已声明 location 变量，可写：\n<p>地点：{{location}} · 天气：小雨</p>',
  after: '例如，在回复后显示关系变化。若已声明 affinity 变量，可写：\n<p>好感度：{{affinity}}</p>\n更新规则：读者归还失物时，好感度增加 2。',
  css: '.xyuno-prose message { color: #33445a; }\n.xyuno-opening { line-height: 1.7; }\n.xyuno-scene-bar { padding: 8px; }',
  output: '例如：读者归还失物，好感度增加 2，每轮最多增加 5。读者说「查看背包」时列出已获得的物品，等读者自己决定下一步。',
  plot: '例如：读者找到黄铜钥匙后，林舟才打开寄存室。如果读者先去站台，就让广播传出线索，把是否折返的选择留给读者。',
};
