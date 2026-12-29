<template>
  <details class="rule-help"><summary>查看允许的写法</summary>
    <ol>
      <li>开场正文用 message、narration、emphasize。scene、status、state 用于对应的输出区段。</li>
      <li>div、p 可分段，br 可换行。正文以外的装饰文字可标记 data-display-only。</li><li>开场白和状态栏可用列表、表格和折叠结构。对白和旁白不能互相嵌套。</li>
      <li>素材图片使用 data-asset-id。</li><li>开场白可用 class、id 关联样式代码。</li>
      <li>状态栏避开 style 标签、静态行内样式、font、center 和颜色、对齐、宽高等装饰属性。</li>
      <li>美化写到样式代码。</li><li>页面选择器以 .xyuno-、#xyuno- 或 [data-xyuno-] 开头。</li>
      <li>不要选择 html、body、:root 或单独的 *。</li><li>不要按输入值或控件状态读取内容。</li>
      <li>不支持 :has()。</li><li>伪类可用 hover、active、focus、focus-visible、first-child、last-child、nth-child、nth-of-type、not、is、where、open。</li>
      <li>伪元素可用 before、after、first-letter、first-line、selection、placeholder。</li>
      <li>规则最多 400 条，嵌套最多 4 层。</li><li>content 只写空串或单个装饰符号。</li>
      <li>不支持 @import、behavior、expression()、-moz-binding。</li><li>pointer-events 只能设为 none。</li>
      <li>页面定位使用 static、relative、absolute。</li><li>外链使用 HTTPS。</li><li>每个值最多引用 4 个 url()。</li>
    </ol>
  </details>
</template>
<style scoped>
.rule-help { color: var(--muted); font-size: var(--text-12); }
.rule-help summary { cursor: pointer; }
</style>
