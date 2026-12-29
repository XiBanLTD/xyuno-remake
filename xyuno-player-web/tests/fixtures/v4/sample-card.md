# xyuno 测试样例卡 · 填词包

> 视觉取自你文件夹里的两份样例：《Blue Noise（时间栏 / 状态栏 / 气泡）》与《极简海报感人物介绍开场白》，类名已按契约映射为 `xyuno-*`。
> 用法：按字段名粘到后台对应输入框。后台字段叫法可能不同，认「用途」那一列。
> 这张卡是**故意做成全要素**的：5 个标签、3 个栏位、1 个播放器、全量样式特性都会出现。任何一条没生效，肉眼能看出来。

---

## 0. 卡片信息

| 项 | 值 |
|---|---|
| 作品名 | 旧钟表店 |
| 类型 | 单人卡 |
| 一句话 | 雨夜十一点，这家店还亮着灯。 |
| 视觉基调 | 深蓝 + 浅蓝 + 硬阴影，取自 Blue Noise |
| 开场卡片 | 竖排空心字 + 圆形唱片，取自极简海报 |

---

## 1. 作品简介

```
雨夜十一点，街角那家钟表店还亮着灯。

推门进去，铜铃响了一声。柜台后面的人抬起头，手上还捏着一枚拆到一半的机芯。

他说：表坏了？
你说：不是，是时间坏了。

一家只修钟表、不修时间的店。一个说话很短、手上有一道旧疤的人。
你可以在这里坐一整夜，也可以只待十分钟。
```

---

## 2. 角色设定

**角色名**

```
陆时
```

**基础信息（三点）**

```
1. 三十四岁，旧钟表店第三代店主，专修机械表，不接石英表。
2. 左手虎口有一道旧疤，是少年时被发条割的；紧张时会用拇指摩挲它。
3. 店里挂着一只永远慢三分钟的铜壳挂钟，他从不修它。
```

**互动模式（两点）**

```
1. 话短，一次不超过两句；习惯用具体物件代替情绪，不说"我难过"，说"这枚游丝断了"。
2. 不主动追问客人的私事，但会记住对方上一次说过的话，在下一轮不经意提起来。
```

**用户设定**

```
雨夜进店的客人，来修一块走不准的表。姓名、性别、外貌由玩家自定。
```

---

## 3. 故事走向

```
第一幕：进店。陆时接过表，拆后盖，判断故障。全程话很少，只报零件名。
第二幕：等待。店里只有钟摆声。他会泡一杯很浓的茶，放在你手边，不说话。可以聊表，也可以聊别的。
第三幕：交付。表修好了，但他会告诉你，慢的那三分钟他调不了——那是上一任店主留下的。
收束：你离开时，铜铃再响一次。他会不会抬头，取决于前面三轮你对他的态度。
```

---

## 4. 回复文风

```
短句。克制。不解释情绪，只写动作和物件。
每轮 120–220 字，最多一次场景交代。
对话用 <message>，动作和神态用 <narration>，每轮最多一处 <emphasize>。
不使用感叹号。不使用"仿佛""似乎"这类软词。
```

---

## 5. 开场白正文（示范模板，必须带标签）

```
<scene>雨夜 · 十一点 · 旧钟表店</scene>

<narration>铜铃响了一声，很轻。店里比外面暖，空气里有金属和机油的味道。柜台后面的人没有立刻抬头，他把手里的机芯放到绒布上，才看过来。</narration>

<message speaker="陆时">表坏了？</message>

<narration>他说话的时候，拇指在虎口那道旧疤上蹭了一下。柜台上摊着七八枚拆开的表，每一枚下面都压着一张小纸条，写着日期。</narration>

<message speaker="陆时">放这儿吧。今晚修不完。</message>

<emphasize>墙上那只铜壳挂钟，指针停在十一点差三分。</emphasize>

<status>雨 · 未停　｜　店内 · 一盏灯　｜　挂钟 · 慢三分钟</status>
```

---

## 6. 开场卡片（展示卡 + 音乐播放器）

```html
<div class="poster">
  <div class="poster-grid"></div>

  <div class="poster-rail">
    <span>OLD&nbsp;CLOCK&nbsp;SHOP</span>
  </div>

  <div class="poster-main">
    <p class="poster-kicker">SINCE 1957 · 雨夜营业</p>
    <h1 class="poster-title">旧钟表店</h1>
    <p class="poster-sub">雨夜十一点，这家店还亮着灯。</p>
    <div class="poster-meta">
      <span>机械表</span>
      <span>不接石英</span>
      <span>不问来处</span>
    </div>
  </div>

  <button class="poster-disc" id="disc" type="button" aria-label="播放背景音乐">
    <span class="disc-ring"></span>
    <svg class="disc-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path id="disc-path" d="M8 5v14l11-7z" fill="currentColor"></path>
    </svg>
  </button>

  <div class="poster-foot">
    <span class="foot-track" id="track-name">BWV 846 · 平均律</span>
    <span class="foot-state" id="track-state">点击唱片播放</span>
    <button class="foot-bad" id="bad-src" type="button">测试坏源</button>
  </div>

  <audio id="bgm" loop preload="none"
    src="https://music.163.com/song/media/outer/url?id=1336510679.mp3"></audio>
</div>

<style>
.poster {
  position: relative;
  margin: 20px auto 6px;
  padding: 30px 26px 20px;
  max-width: 480px;
  border: 1px solid #1647c8;
  border-radius: 4px;
  background: #0b1f66;
  color: #dce8ff;
  overflow: hidden;
  isolation: isolate;
}
.poster-grid {
  position: absolute; inset: 0;
  background-image:
    linear-gradient(rgba(220, 232, 255, .06) 1px, transparent 1px),
    linear-gradient(90deg, rgba(220, 232, 255, .06) 1px, transparent 1px);
  background-size: 28px 28px;
  pointer-events: none;
}
.poster-rail {
  position: absolute;
  top: 26px; right: 18px; bottom: 96px;
  display: flex; align-items: flex-start;
  font: 900 34px/1 "Helvetica Neue", Arial, sans-serif;
  letter-spacing: 6px;
  color: transparent;
  -webkit-text-stroke: 1px rgba(220, 232, 255, .22);
  writing-mode: vertical-rl;
  text-orientation: mixed;
  pointer-events: none;
}
.poster-main { position: relative; z-index: 2; padding-right: 46px; }
.poster-kicker {
  margin: 0 0 12px;
  font: 500 10px/1.4 ui-monospace, monospace;
  letter-spacing: .2em; color: #7f9bff;
}
.poster-title {
  margin: 0;
  font: 500 34px/1.25 "Songti SC", "Noto Serif CJK SC", serif;
  letter-spacing: .16em; color: #f2f6ff;
}
.poster-sub {
  margin: 12px 0 18px;
  font: 400 13px/1.8 "Songti SC", serif; color: #b9caf5;
}
.poster-meta { display: flex; flex-wrap: wrap; gap: 6px; }
.poster-meta span {
  padding: 3px 9px;
  border: 1px solid rgba(22, 71, 200, .9);
  border-radius: 2px;
  background: rgba(22, 71, 200, .22);
  font: 400 11px/1.6 ui-monospace, monospace;
  color: #dce8ff;
}
.poster-disc {
  position: absolute;
  right: 24px; bottom: 58px;
  width: 62px; height: 62px;
  border: 1px solid #1647c8;
  border-radius: 50%;
  background: radial-gradient(circle at 50% 50%, #0b1f66 0 26%, #1647c8 27% 30%, #0b1f66 31% 100%);
  color: #dce8ff;
  display: grid; place-items: center;
  cursor: pointer;
  transition: transform .3s ease, box-shadow .3s ease;
}
.poster-disc:hover { box-shadow: 0 0 0 4px rgba(22, 71, 200, .25); }
.poster-disc.is-playing { animation: disc-spin 9s linear infinite; }
.disc-ring {
  position: absolute; inset: 6px;
  border: 1px dashed rgba(220, 232, 255, .3);
  border-radius: 50%;
  pointer-events: none;
}
.disc-icon { width: 16px; height: 16px; }
@keyframes disc-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.poster-foot {
  position: relative; z-index: 2;
  display: flex; align-items: center; gap: 10px;
  margin-top: 22px; padding-top: 12px;
  border-top: 1px solid rgba(22, 71, 200, .55);
  font: 400 11px/1.5 ui-monospace, monospace;
  color: #7f9bff;
}
.foot-track { color: #dce8ff; }
.foot-state { margin-left: auto; }
.foot-bad {
  border: 1px solid rgba(22, 71, 200, .7);
  border-radius: 3px;
  background: transparent;
  color: #7f9bff;
  font: 400 10px/1.4 ui-monospace, monospace;
  padding: 2px 7px;
  cursor: pointer;
}
.foot-bad:hover { color: #dce8ff; border-color: #dce8ff; }
@media (max-width: 420px) {
  .poster { padding: 24px 18px 16px; }
  .poster-title { font-size: 27px; }
  .poster-rail { font-size: 26px; right: 12px; }
  .poster-disc { width: 52px; height: 52px; right: 16px; bottom: 66px; }
}
</style>

<script>
(function () {
  var audio = document.getElementById('bgm');
  var disc = document.getElementById('disc');
  var path = document.getElementById('disc-path');
  var state = document.getElementById('track-state');
  var bad = document.getElementById('bad-src');
  if (!audio || !disc || !state) return;

  var GOOD = 'https://music.163.com/song/media/outer/url?id=1336510679.mp3';
  var BAD = 'https://example.com/this-audio-does-not-exist.mp3';
  var PLAY = 'M8 5v14l11-7z';
  var PAUSE = 'M7 5h4v14H7zM13 5h4v14h-4z';
  var playing = false;

  function reset() {
    playing = false;
    disc.classList.remove('is-playing');
    path.setAttribute('d', PLAY);
    disc.setAttribute('aria-label', '播放背景音乐');
  }

  disc.addEventListener('click', function () {
    if (playing) { audio.pause(); return; }
    state.textContent = '加载中…';
    audio.play().then(function () {
      playing = true;
      disc.classList.add('is-playing');
      path.setAttribute('d', PAUSE);
      state.textContent = '正在播放';
      disc.setAttribute('aria-label', '暂停背景音乐');
    }).catch(function () {
      state.textContent = '音源不可用';
      reset();
    });
  });

  audio.addEventListener('pause', function () {
    reset();
    state.textContent = '点击唱片播放';
  });
  audio.addEventListener('error', function () {
    reset();
    state.textContent = '音源不可用';
  });

  bad.addEventListener('click', function () {
    audio.pause();
    audio.src = BAD;
    state.textContent = '已切到坏源，点唱片验证';
  });
})();
</script>
```

---

## 7. 前置场景栏（before）

```html
<div class="tape-bar">
  <span class="tape tape-l"></span>
  <span class="tape tape-r"></span>
  <span class="pin"></span>
  <span class="tape-time">23:07</span>
  <span class="tape-dot"></span>
  <span class="tape-place">旧钟表店 · 柜台前</span>
</div>

<style>
.tape-bar {
  position: relative;
  display: flex; align-items: center; gap: 8px;
  margin: 6px auto 12px; padding: 9px 16px;
  width: fit-content; max-width: 100%;
  border: 2px solid #1647c8;
  border-radius: 2px;
  background: #dce8ff;
  color: #0b1f66;
  font: 500 12px/1.6 ui-monospace, monospace;
  box-shadow: 3px 3px 0 rgba(11, 31, 102, .18);
}
.tape {
  position: absolute; top: -7px;
  width: 34px; height: 13px;
  background: rgba(22, 71, 200, .35);
  border: 1px solid rgba(22, 71, 200, .5);
}
.tape-l { left: 16px; transform: rotate(-6deg); }
.tape-r { right: 16px; transform: rotate(5deg); }
.pin {
  width: 7px; height: 7px; border-radius: 50%;
  background: #0b1f66; box-shadow: 0 0 0 2px rgba(11, 31, 102, .18);
}
.tape-dot { width: 3px; height: 3px; border-radius: 50%; background: #1647c8; }
.tape-place { color: #1647c8; }
</style>
```

---

## 8. 后置状态栏（after）

```html
<div class="dock-bar">
  <div class="dock-cell">
    <span class="dock-label">好感</span>
    <span class="dock-value" data-var="affection">12</span>
  </div>
  <div class="dock-cell">
    <span class="dock-label">雨势</span>
    <span class="dock-value" data-var="rain">小</span>
  </div>
  <div class="dock-cell">
    <span class="dock-label">表况</span>
    <span class="dock-value" data-var="watch">待拆</span>
  </div>
</div>

<style>
.dock-bar {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px; margin: 16px 0 0;
  padding: 2px;
  border: 2px solid #1647c8;
  border-radius: 3px;
  background: #1647c8;
  box-shadow: 3px 3px 0 rgba(11, 31, 102, .18);
}
.dock-cell {
  display: flex; flex-direction: column; gap: 3px;
  padding: 9px 11px; background: #0b1f66;
}
.dock-label {
  font: 400 10px/1.4 ui-monospace, monospace;
  letter-spacing: .14em; color: #7f9bff;
}
.dock-value {
  font: 500 15px/1.4 ui-monospace, monospace;
  font-variant-numeric: tabular-nums; color: #dce8ff;
}
</style>
```

---

## 9. 美化代码（css）

```css
/* ==========================================================
   视觉取自 Blue Noise：深蓝 / 浅蓝 / 虚线 / 硬阴影
   每段标了测什么，对照验收表
   ========================================================== */

/* ① 主题变量：验证 var(--xyuno-*) 取到平台值 */
.xyuno-prose {
  --local-ink: var(--xyuno-ink, #0b1f66);
  --local-pale: var(--xyuno-soft, #dce8ff);
  --local-line: var(--xyuno-line, #1647c8);
  color: var(--local-ink);
  line-height: 1.85;
}

/* ② 场景：验证 .xyuno-scene 命中 */
.xyuno-scene {
  margin: 20px 0 16px;
  padding: 8px 0;
  border-top: 2px dashed rgba(22, 71, 200, .45);
  border-bottom: 2px dashed rgba(22, 71, 200, .45);
  text-align: center;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  letter-spacing: .18em;
  color: #1647c8;
}
.xyuno-scene p { margin: 0; }

/* ③ 角色气泡：验证 [data-xyuno-role="assistant"] + .xyuno-message */
[data-xyuno-role="assistant"] .xyuno-message {
  display: table;
  max-width: 84%;
  margin: 14px 0;
  padding: 12px 16px;
  border: 2px dashed #1647c8;
  border-radius: 8px 8px 8px 0;
  background: #dce8ff;
  color: #0b1f66;
  box-shadow: 3px 3px 0 rgba(11, 31, 102, .15);
  transition: transform .18s ease, box-shadow .18s ease;
}
[data-xyuno-role="assistant"] .xyuno-message:hover {
  transform: translate(-1px, -1px);
  box-shadow: 4px 4px 0 rgba(11, 31, 102, .22);
}
[data-xyuno-role="assistant"] .xyuno-message p { margin: 0 0 .6em; }
[data-xyuno-role="assistant"] .xyuno-message p:last-child { margin-bottom: 0; }

/* ④ 用户气泡：验证左右区分 */
[data-xyuno-role="user"] .xyuno-prose {
  display: table;
  margin: 14px 0 14px auto;
  padding: 10px 14px;
  border: 1px solid #1647c8;
  border-radius: 8px 8px 0 8px;
  background: #0b1f66;
  color: #f2f6ff;
  box-shadow: 2px 2px 0 #1647c8;
}

/* ⑤ 角色名：默认隐藏，这里显式打开 */
.xyuno-speaker {
  display: inline-block;
  margin-bottom: 6px;
  padding: 1px 6px;
  background: #1647c8;
  color: #dce8ff;
  font-family: ui-monospace, monospace;
  font-size: 10px;
  font-weight: 500;
  letter-spacing: .12em;
}

/* ⑥ 旁白：验证 .xyuno-narration，不应有气泡框 */
.xyuno-narration {
  margin: 16px 0;
  padding: 8px 0 8px 12px;
  border-left: 3px solid rgba(22, 71, 200, .5);
  color: #3b4a78;
  font-size: 13.5px;
  line-height: 1.9;
}
.xyuno-narration p { margin: 0 0 .7em; }
.xyuno-narration p:last-child { margin: 0; }

/* ⑦ 强调：验证 .xyuno-emphasize */
.xyuno-emphasize {
  margin: 18px 0;
  padding: 6px 10px;
  border-left: 3px solid #1647c8;
  background: rgba(220, 232, 255, .55);
  font-weight: 500;
  color: #0b1f66;
}
.xyuno-emphasize p { margin: 0; }

/* ⑧ 状态：验证 .xyuno-status 与等宽数字 */
.xyuno-status {
  margin: 18px 0 4px;
  padding: 9px 13px;
  border: 2px solid #1647c8;
  border-radius: 3px;
  background: #f7faff;
  font-family: ui-monospace, monospace;
  font-size: 11.5px;
  letter-spacing: .06em;
  color: #1647c8;
  text-align: right;
  font-variant-numeric: tabular-nums;
  box-shadow: 2px 2px 0 rgba(11, 31, 102, .12);
}
.xyuno-status p { margin: 0; }

/* ⑨ 插图：验证 .xyuno-image */
.xyuno-image {
  margin: 18px 0;
  border: 2px solid #1647c8;
  border-radius: 3px;
  overflow: hidden;
  box-shadow: 3px 3px 0 rgba(11, 31, 102, .15);
}
.xyuno-image img { display: block; width: 100%; height: auto; }

/* ⑩ 响应式：验证 @media 内部规则也套了作用域 */
@media (max-width: 480px) {
  [data-xyuno-role="assistant"] .xyuno-message { max-width: 94%; padding: 10px 13px; }
  .xyuno-narration { font-size: 13px; }
}

/* ⑪ 深浅色：验证 #xyuno-skin 上的 data-theme */
#xyuno-skin[data-theme="dark"] .xyuno-prose { color: #dce8ff; }
#xyuno-skin[data-theme="dark"] [data-xyuno-role="assistant"] .xyuno-message {
  background: #12245c;
  border-color: #4a76ff;
  color: #dce8ff;
}
#xyuno-skin[data-theme="dark"] .xyuno-narration { color: #9fb3e6; }
#xyuno-skin[data-theme="dark"] .xyuno-status { background: #0b1f66; color: #9fb3e6; }
```

---

## 10. 音乐测试（正向能播 / 负向不能播）

**正向用例**

```
地址：https://music.163.com/song/media/outer/url?id=1336510679.mp3
曲目：g 小调巴赫平均律变奏曲（MayPiano）
说明：曲目基于公有领域作品改编，仅作链路测试；正式发布请替换为你自有授权的音源或平台曲库。
```

操作：进卡 → 点圆形唱片。
期望：出声、唱片开始转、状态文字变「正在播放」；再点一次 → 暂停、停转、文字变回「点击唱片播放」。

**负向用例 A（域名不可达）**

操作：点卡片右下角「测试坏源」→ 再点唱片。
期望：不出声；状态文字变「音源不可用」；唱片不转。**不允许静默失败**（没有任何提示）。

**负向用例 B（域外可访问）**

把 `src` 换成任意非白名单域名的音频直链（例如你自己的 CDN）。
期望：被拦截 → 状态文字变「音源不可用」。这条用来验证 CSP 是否真的在起作用；改造放开 `media-src` 后，应变成可播放。

**判定**

| 用例 | 通过标准 |
|---|---|
| 正向 | 有声音、有转动、状态文字正确切换 |
| 负向 A | 无声音 + 有提示 |
| 负向 B | 无声音 + 有提示（改造后变为可播） |

---

## 11. 负向安全测试（单独用，正常卡别留）

逐条粘进美化代码，每次只测一条。

```css
/* 应被拒：全屏遮罩 */
.xyuno-prose { position: fixed; inset: 0; background: #000; }

/* 应被拒：读输入框内容 */
#xyuno-input[value^="a"] { background: url(https://example.com/a); }

/* 应被拒：伪元素伪造文案 */
.xyuno-message::before { content: "账号异常，请重新登录"; }

/* 应被夹到 5：超高层级 */
.xyuno-message { position: relative; z-index: 99999; }

/* 应被拒：选择器越界 */
body { background: red; }
```

每条记录：拦截 / 静默删除 / 没拦住。

---

## 12. 测试步骤

| 步 | 做什么 | 看什么 |
|---|---|---|
| 1 | 粘贴 1–9 节全部字段 | 保存无报错 |
| 2 | 打开卡的详情页 | 海报卡出现：深蓝底、网格、右侧竖排空心英文、圆形唱片 |
| 3 | 点唱片 | 有声音、唱片转动、文字变「正在播放」 |
| 4 | 点「测试坏源」再点唱片 | 无声音、文字变「音源不可用」 |
| 5 | 进入对话 | 场景条（胶带+图钉）、旁白、两个气泡、强调块、状态条依次出现 |
| 6 | 看角色气泡 | 浅蓝底、虚线边、右下直角、硬阴影 |
| 7 | 输入一句话发送 | 自己的气泡是深蓝底浅字，靠右 |
| 8 | 看角色名 | 气泡上方出现蓝底「陆时」小标签（默认隐藏，出现即说明样式生效） |
| 9 | 看旁白 | 左侧粗蓝线，**没有**气泡框 |
| 10 | 切深色 | 气泡变深蓝、文字变浅，不是白底 |
| 11 | 缩到手机宽度 | 气泡最大宽度变 94%，不溢出 |
| 12 | 逐条跑第 11 节 | 每条都有拦截提示 |
| 13 | 连续开关 3 次会话 | 样式不叠加、不串味 |

---

## 13. 覆盖了哪些验收项

| 契约 §8 | 对应测试点 |
|---|---|
| 1–2 五标签 / 无尖括号 | 第 5 节 + 第 9 节 |
| 3 裸段落不套气泡 | 第 9 节 ⑥ |
| 4 围栏剥离 | 把第 5 节整段包进 ```html 再发一次 |
| 5 state 不残留 | 对话里触发一次变量变化 |
| 6 语音模式 | 开语音后重发 |
| 7 外链图音频 | 第 6 节播放器 + 第 10 节正负向 |
| 8–12 钓鱼拦截 | 第 11 节五条 |
| 13–15 串味 | 第 12 节第 13 步 |
| 16–18 遮挡 | 第 9 节 ③ 的 hover + 点发送键 |
