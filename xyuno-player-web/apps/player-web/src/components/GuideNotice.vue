<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { X } from '@lucide/vue';

defineProps<{ kind: 'discover' | 'creator' }>();
const emit = defineEmits<{ shown: []; dismiss: [confirmed: boolean] }>();
const dialog = ref<HTMLDialogElement>();
const read = ref(false);

onMounted(() => {
  dialog.value?.showModal();
  if (dialog.value?.open) emit('shown');
});
onBeforeUnmount(() => dialog.value?.close());

function dismiss(confirmed: boolean) {
  if (!dialog.value?.open) return;
  dialog.value.close();
  emit('dismiss', confirmed);
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog" class="guide-notice" :data-kind="kind" aria-labelledby="guide-notice-title"
      @cancel.prevent="dismiss(false)" @keydown.esc.stop.prevent="dismiss(false)" @click.self="dismiss(false)"
    >
      <button type="button" class="notice-close" aria-label="关闭公告" @click="dismiss(false)">
        <X :size="17" />
      </button>
      <section v-if="kind === 'discover'" class="welcome">
        <svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" class="brand" aria-hidden="true">
          <defs>
            <linearGradient id="guideHeart" x1="0.12" y1="0.05" x2="0.88" y2="0.95">
              <stop offset="0" stop-color="#ffffff"></stop>
              <stop offset="0.28" stop-color="#fde3ee"></stop>
              <stop offset="0.58" stop-color="#d9c9ef"></stop>
              <stop offset="0.82" stop-color="#b9c8e8"></stop>
              <stop offset="1" stop-color="#a8dbe6"></stop>
            </linearGradient>
            <linearGradient id="guideRing" x1="0" y1="0" x2="1" y2="0.2">
              <stop offset="0" stop-color="#f0b6cf"></stop>
              <stop offset="0.42" stop-color="#e6d8f3"></stop>
              <stop offset="0.72" stop-color="#bfe6e2"></stop>
              <stop offset="1" stop-color="#a9e6da"></stop>
            </linearGradient>
          </defs>
          <g transform="rotate(-14 100 104)">
            <path d="M22 104 A78 25 0 0 1 178 104" fill="none" stroke="url(#guideRing)" stroke-width="10" stroke-linecap="round"></path>
          </g>
          <path d="M100 152 C 62 124 48 96 66 76 C 80 60 96 64 100 80 C 104 64 120 60 134 76 C 152 96 138 124 100 152 Z" fill="url(#guideHeart)"></path>
          <g transform="rotate(-14 100 104)">
            <path d="M178 104 A78 25 0 0 1 22 104" fill="none" stroke="url(#guideRing)" stroke-width="10" stroke-linecap="round"></path>
          </g>
          <path d="M156 126 l5 12 12 5 -12 5 -5 12 -5 -12 -12 -5 12 -5 z" fill="#e8faf1" opacity=".95"></path>
        </svg>
        <h2 id="guide-notice-title">欢迎来到芯宇宙</h2>
        <p class="sub">演你想演的故事</p>
        <p class="intro">芯宇宙是 AI 角色扮演与剧情演绎平台<br>你可以选一个身份，和喜欢的角色把故事演下去</p>
        <ul>
          <li>芯宇宙仅有网页版与安卓版 App。请勿把密码或验证码告诉任何人，谨防账号被盗。</li>
          <li>所有内容均由 <b>AI 生成</b>，请勿轻信或被误导，亦请勿引导 AI 生成违规内容。</li>
          <li>芯宇宙<b>禁止未成年人</b>使用。</li>
          <li>内容仅供娱乐，请理性区分虚拟与现实。</li>
        </ul>
        <button type="button" class="button primary notice-confirm" @click="dismiss(true)">确认并开启旅程</button>
      </section>

      <section v-else class="creator">
        <header>
          <h2 id="guide-notice-title">写给创作者的一封信</h2>
          <div class="rule" aria-hidden="true"></div>
        </header>
        <div class="creator-body" role="region" aria-label="创作须知" tabindex="0">
          <p class="to">致每一位在芯宇宙写故事的人</p>

          <p>我们欢迎你来到这里。</p>

          <p>这里已经有许多人写下的故事，往后也会有你的故事。在你落笔之前，我们想先和你说明五件事。希望你能认真看完。</p>

          <p>其一，<b>你拥有自己创作内容的完整版权</b>。人设、开场白、世界线与状态栏，版权全部归你。芯宇宙负责展示、分发和审核这些作品。如果你某天不想再让作品留存，可以在「我的创作」操作下架，不需要说明理由。</p>

          <p class="key"><em>其二</em>，<b>芯宇宙不接受以下题材</b>。</p>

          <ul class="bans">
            <li><b>禁止</b>作品出现涉及或暗示色情的内容。</li>
            <li><b>禁止</b>作者以真实人物或组织为原型进行创作。</li>
            <li><b>禁止</b>作品发布针对种族、性别、宗教的仇恨言论。</li>
            <li><b>禁止</b>作品描写虐待现实中动物与真人的行为。</li>
          </ul>

          <p class="ok">神话、传说与虚构物种不在此限，你可以放心创作。</p>

          <p>其三，你发布作品时，<b>请把标签填写准确</b>。你必须如实填写性向、分级与偏好，因为读者依靠这些标签找到喜欢的故事，也依靠它们避开不想看的内容。系统会把标注不实的公开作品转为私密或移除。如果你屡次如此，我们会限制你的账号。</p>

          <p>其四，你使用状态栏、正则或全局美化时，<b>请不要遮挡正文</b>，也不要改动发送框与设置面板等原生控件。你不可以借美化读取用户的输入、跳转外部链接或收集任何数据。你的美化只对你本人发布的内容生效。</p>

          <p>其五，<b>请不要把他人的作品当成自己的</b>。站内站外的卡片、文案与美化，如果你没有获得授权，都不应该使用。我们核实存在抄袭的作品会将其下架。如果情节严重，我们会封禁你的账号。</p>

          <p>如果你违反了上述任何一条，<b>我们会隐藏、下架或冻结你的作品，也可能封禁你的账号</b>。芯宇宙的审核工作由 AI 与人工共同完成。如果你认为我们的判断有误，可以通过消息页的芯宇宙 AI 助手反馈，我们会重新审阅。</p>

          <p>我们愿你在这里写得尽兴，也写得安心。</p>

          <div class="sign">
            <b>芯宇宙</b>
            <span>2026 年 12 月</span>
            <div class="seal">芯</div>
          </div>
        </div>
        <footer>
          <label><input v-model="read" type="checkbox">已阅读本页创作须知</label>
          <button type="button" class="button primary notice-confirm" :disabled="!read" @click="dismiss(true)">开始写我的卡</button>
        </footer>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
.guide-notice {
  --room: calc(100dvh - max(32px, env(safe-area-inset-top) * 2, env(safe-area-inset-bottom) * 2));
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(404px, calc(100% - 32px));
  max-width: none;
  max-height: var(--room);
  padding: 0;
  color: var(--ink);
  background: var(--surface-solid);
  font-family: var(--serif);
  border: 1px solid var(--border);
  border-radius: var(--r-l);
  box-shadow: var(--shadow);
  overflow: hidden;
}
.guide-notice[open] { animation: notice-in var(--dur-slow) var(--ease-emphasis) both; }
.guide-notice::backdrop { background: rgb(17 17 23 / .32); backdrop-filter: blur(9px); }
.guide-notice .notice-close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  border-radius: 50%;
}
.notice-close:hover { color: var(--ink); background: var(--line); }
.guide-notice .notice-confirm { font-size: var(--text-15); min-height: 44px; }
.guide-notice ul { margin: 0; padding: 0; list-style: none; }
.guide-notice li { position: relative; }
.guide-notice li::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 1em;
  background: var(--accent);
  width: 5px;
  height: 5px;
  border-radius: 50%;
}
.welcome, .creator-body { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.welcome { max-height: calc(var(--room) - 2px); text-align: center; padding: 28px clamp(16px, 5vw, 30px) 24px; }
.brand { display: block; margin: 0 auto 10px; width: 76px; height: 76px; }
.sub { margin-top: 7px; color: var(--muted); font-size: var(--text-13); letter-spacing: .14em; }
.intro { margin: 18px 0; font-size: var(--text-15); line-height: 1.9; text-wrap: balance; }
.welcome ul { border: 1px solid var(--line); border-radius: var(--r-m); margin-bottom: 20px; text-align: left; }
.welcome li { color: var(--muted); padding: 12px 14px 12px 30px; font-size: var(--text-13); line-height: 1.8; }
.welcome li::before { left: 14px; top: calc(12px + .72em); }
.welcome li + li { border-top: 1px solid var(--line); }
.welcome b { color: var(--ink); }
.welcome .notice-confirm { width: 100%; }

.guide-notice[data-kind="creator"] { width: min(620px, calc(100% - 32px)); }
.creator { display: flex; flex-direction: column; height: min(82dvh, 640px, var(--room) - 2px); }
.creator header { padding: 28px 42px 0; text-align: center; }
.creator header h2 { font-size: var(--text-19); letter-spacing: .08em; }
.rule { width: 120px; margin: 14px auto 0; background: linear-gradient(90deg, transparent, var(--accent), transparent); height: 1px; }
.rule::after { content: ''; display: block; width: 6px; height: 6px; background: var(--accent); margin: auto; transform: translateY(-50%) rotate(45deg); }
.creator-body { flex: 1; min-height: 0; margin-top: 16px; padding: 4px clamp(18px, 6vw, 46px) 8px; font-size: var(--text-15); line-height: 2; outline-offset: -3px; }
.creator-body p { margin-bottom: 12px; text-indent: 2em; }
.creator-body .to { text-indent: 0; }
.creator-body em { font-weight: 600; font-style: normal; }
.bans li { padding: 3px 0 3px 20px; }
.sign { margin: 24px 0 6px; display: grid; justify-items: end; gap: 4px; }
.sign span { color: var(--muted); font-size: var(--text-12); }
.seal { transform: rotate(-7deg); color: var(--accent); border: 1px solid; border-radius: 5px; display: grid; place-items: center; width: 40px; height: 40px; }
.creator footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; padding: 10px clamp(14px, 5vw, 34px) 16px; border-top: 1px solid var(--line); }
.creator label { display: flex; align-items: center; gap: 6px; font-size: var(--text-13); color: var(--muted); min-height: 38px; cursor: pointer; }
.creator input { width: 16px; height: 16px; padding: 0; margin: 0; accent-color: var(--accent); }
@keyframes notice-in { from { opacity: 0; transform: translateY(14px) scale(.975); } to { opacity: 1; transform: none; } }
@media (max-width: 414px) {
  .creator .notice-confirm { width: 100%; }
  .creator header h2 { font-size: var(--text-17); letter-spacing: .02em; }
}
@media (max-height: 480px) {
  .creator { height: calc(var(--room) - 2px); }
  .creator header { padding-top: 12px; }
  .creator footer { padding-block: 4px; }
  .creator-body { margin-top: 8px; }
}
@media (prefers-reduced-motion: reduce) { .guide-notice[open] { animation: none; } }
</style>
