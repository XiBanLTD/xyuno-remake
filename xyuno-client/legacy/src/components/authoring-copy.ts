// v4 original copy, with unsupported scripting/state-HTML instructions adapted
// to the product's static rendering and JSON state protocol.
export const authoringCopy = {
  showcase: `⚠ 核心规范（请务必遵守）：
只写卡片内部的静态结构，不要写 <html> / <body>；样式写进「样式代码」，不要使用脚本。

▸ 常用写法参考：
用法A（静态卡片）
<div class="card"><h2>序章</h2><p>雨夜，你在城门口停下脚步。</p></div>

用法B（带变量的卡片）
<div class="card"><h2>{{char}}</h2><p>好感度 {{affinity}}</p></div>`,
  opening: `只写开场内容、结构和变量绑定。禁止 <style>、静态 style、<font>、<center> 等美化写法；装饰与动画写到「样式代码」。
角色对白使用 <message speaker="角色名">，旁白使用 <narration>，强调使用 <emphasize>；可保留带 class 的 HTML 结构。
开场白样式以 .xyuno-opening 开头。变量沿用前后置栏定义；允许 style="width:{{affinity}}%"，不能夹带静态美化。

<narration class="arrival">雨声压过脚步，城门在身后合上。</narration>
<message speaker="迟珩">别回头。</message>`,
  before: `只写前置内容、结构和变量绑定。禁止 <style>、静态 style、<font>、<center> 等美化写法；装饰与动画写到「样式代码」。
变量声明放在 <variables>JSON</variables>，与后置共用，不重复声明。图片使用已上传的 data-asset-id。允许折叠、表格和图片尺寸。

<div class="xyuno-scene-bar"><span>时间 {{time}}</span><span>地点 {{place}}</span></div>

数值条（静态外观放到样式代码）：
<variables>{"affinity":{"type":"integer","default":0,"min":0,"max":100}}</variables>
<div class="xyuno-scene-bar"><div class="fill" style="width:{{affinity}}%"></div></div>`,
  after: `只写后置内容、结构和变量绑定。禁止 <style>、静态 style、<font>、<center> 等美化写法；装饰与动画写到「样式代码」。
后置提示词及正文不改写。变量使用 {{变量名}}，与前置共用；声明放在 <variables>JSON</variables>，不重复声明。不要把 HTML 包进 <state>，它仅用于 JSON 状态更新。

<details class="xyuno-state-bar" open><summary>当前状态</summary><div>地点 {{place}}</div><div class="fill" style="width:{{affinity}}%"></div></details>`,
  css: `只放纯 CSS，不带 <style> 标签。开场白、前置、后置分别使用 .xyuno-opening、.xyuno-scene-bar、.xyuno-state-bar。
支持卡片沙盒内动画、@keyframes、@font-face、HTTPS 资源、伪元素和响应式；不会增加资源内容审核。页面操作控件继续受平台保护。
拆分时保留原声明顺序、继承和权重，不要统一加 !important。运行期变量绑定留在内容栏。

.xyuno-state-bar .fill { background: var(--xyuno-accent); height: 8px; }
@keyframes xyuno-glow { from { opacity: .65; } to { opacity: 1; } }
.xyuno-state-bar .fill { animation: xyuno-glow 2s ease-in-out infinite alternate; }`,
  output: `⚠ 核心规范（请务必遵守）：
状态变量变化使用 <state>{"set":{"变量名":值}}</state>；不在 <state> 中输出 HTML、脚本或样式。

▸ 常用写法参考：
用法A（数值规则）
根据剧情的发展，有序有规律地调整好感度；好感度区间 0–100，单次变动不超过 5。

用法B（指令）
当玩家点击「查看小手机」时，在正文描述手机界面；状态变化只更新已定义的变量。`,
  plot: `⚠ 核心规范（请务必遵守）：
条件要能被判断（数值、时间、地点、事件），结果要能在正文里发生；不写「顺其自然」这类无法执行的描述。

▸ 常用写法参考：
用法A（条件式）
好感度 ≥ 80 才允许同行；第三夜城门失火之后，主角必须受伤，且不再主动开口。

用法B（年表式）
第一日 相识 → 第三日 试探 → 第五日 表白被拒 → 第七日 真相揭露 → 第九日 二选一。`,
};
