<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { MessageCircle } from '@lucide/vue';
import { app } from '../../../../packages/web-shared/src/store';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import { useCheckinRefresh } from '../services/checkin';
import { rewardTerms, type RewardSource } from '../services/timed-wallet';

const props = defineProps<{ compact?: boolean; chatOnly?: boolean; chatReward?:RewardSource; onSettled?: (owner: string) => void }>();
type Action = 'chat' | 'comment' | 'share';
type Task = { action: Action; day: string; progress: number; goal: number; points: number; xp: number; claimed: boolean };
type Tasks = { xp: number; level: number; items: Task[] };
const labels: Record<Action, string> = { chat: '完成聊天回合', comment: '发表获准评论', share: '分享作品链接' };
const tasks = ref<Tasks>();
const visibleTasks = computed(() => tasks.value?.items.filter(task => !props.chatOnly || task.action === 'chat') ?? []);
const busy = ref(false), message = ref(''), error = ref('');
let requestId = 0;

async function update(task?: Task) {
  if (busy.value || !app.authenticated || !app.businessMode) return;
  const owner = app.key, request = ++requestId;
  const current = () => owner === app.key && request === requestId;
  busy.value = true;
  error.value = message.value = '';
  let confirmed = false, claimError: unknown;
  try {
    if (task) {
      try {
        const receipt = await productRequest('/points/daily-tasks/' + task.action, 'POST', {});
        if (!current()) return;
        confirmed = true;
        message.value = receipt.replay ? '奖励已领取。' : props.chatOnly
          ? `已领取 ${receipt.points} 电量。`
          : `已领取 ${receipt.points} 电量和 ${receipt.xp} 成长值。`;
      } catch (reason) {
        claimError = reason;
      }
    }
    if (!current()) return;
    const snapshot: Tasks = await productRequest('/points/daily-tasks');
    if (!current()) return;
    tasks.value = snapshot;
    if (claimError) {
      const refreshed = snapshot.items.find(item => item.action === task?.action && item.day === task.day);
      if (refreshed?.claimed) {
        message.value = '奖励已领取。';
      } else if (refreshed && refreshed.progress < refreshed.goal) {
        error.value = '任务尚未达标，已刷新当前进度。';
      } else error.value = operationError(claimError, '领取结果未确认，请重试。');
    }
  } catch (reason) {
    if (current()) {
      // Until a read succeeds, block a second submission from the stale row.
      error.value = operationError(reason, confirmed ? '奖励已确认，任务记录暂时无法读取。' : '任务状态暂不可用，请重试。');
    }
  } finally {
    if (current()) busy.value = false;
    if (task) props.onSettled?.(owner);
  }
}

watch(() => [app.key, app.authenticated, app.businessMode], () => {
  requestId++;
  tasks.value = undefined;
  busy.value = false;
  error.value = message.value = '';
  void update();
}, { immediate: true });
useCheckinRefresh(() => app.authenticated && app.businessMode, () => { void update(); });
const foreground=()=>{if(!document.hidden)void update();};
window.addEventListener('focus',foreground);
onBeforeUnmount(() => { requestId++;window.removeEventListener('focus',foreground); });
</script>

<template>
  <section class="daily-tasks stack" aria-label="每日任务">
    <p v-if="!app.authenticated">登录后查看每日任务。</p>
    <p v-else-if="!app.businessMode">连接账户后查看每日任务。</p>
    <template v-else>
      <p v-if="tasks?.level && !compact">Lv.{{ tasks.level }} · 成长值 {{ tasks.xp }}</p>
      <p v-if="!compact && busy && !tasks" role="status">正在加载每日任务…</p>
      <p v-if="!compact && tasks && !visibleTasks.length">{{ chatOnly ? '今天没有开放的聊天任务。' : '今天没有开放的每日任务。' }}</p>
      <article v-for="task in visibleTasks" :key="task.action" class="daily-task" :class="{ 'commerce-reward-row': compact, 'reward-detail-row': compact }">
        <span v-if="compact" class="reward-detail-icon" aria-hidden="true"><MessageCircle :size="20" /></span>
        <div>
          <component :is="compact ? 'h4' : 'h3'">{{ compact && task.action === 'chat' ? '今日聊满 '+task.goal+' 轮' : labels[task.action] }}</component>
          <p v-if="compact">{{ task.progress }}/{{ task.goal }}{{ task.action === 'chat' ? ' 轮' : '' }} · {{ task.claimed ? '今天已领' : task.progress < task.goal ? '尚未达成' : '可领取' }}<template v-if="!chatOnly"> · {{ task.xp }} 成长值</template></p>
          <p v-else>{{ task.progress }}/{{ task.goal }} · {{ task.points }} 电量<template v-if="!chatOnly"> · {{ task.xp }} 成长值</template></p>
          <p v-if="task.action==='chat' && task.points && !task.claimed && chatReward">{{ rewardTerms(chatReward) }}</p>
        </div>
        <span v-if="compact" class="reward-detail-amount">+{{ task.points }}</span>
        <button type="button" class="button" :class="compact && !task.claimed && task.progress >= task.goal ? 'primary' : 'quiet'" :disabled="busy || !!error || task.claimed || task.progress < task.goal"
          @click="update(task)">{{ task.claimed ? '已领取' : compact && task.progress < task.goal ? '未达成' : compact && busy ? '核对中…' : '领取奖励' }}</button>
      </article>
      <article v-if="compact && !visibleTasks.length" class="commerce-reward-row reward-detail-row">
        <span class="reward-detail-icon" aria-hidden="true"><MessageCircle :size="20" /></span>
        <div><h4>今日聊天任务</h4><p>{{ busy ? '正在读取进度…' : tasks ? '今日没有可领取的聊天奖励' : '任务进度暂时无法读取' }}</p></div>
        <span class="reward-detail-amount">—</span>
        <button v-if="error" type="button" class="button quiet" :disabled="busy" @click="update()">重试读取任务</button>
      </article>
      <p v-if="message" role="status">{{ message }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <button v-if="error && (!compact || visibleTasks.length)" type="button" class="button quiet" :disabled="busy" @click="update()">重试读取任务</button>
    </template>
  </section>
</template>

<style scoped>
.daily-tasks.stack { gap: 10px; }
.daily-task {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px 12px;
  padding-block: 8px;
  border-block-start: 1px solid var(--border);
}
.daily-task > div { min-width: 0; }
.daily-task :is(h3, h4, p) { margin: 0; }
.daily-task p { color: var(--muted); }
.daily-task button { max-width: 100%; }
</style>
