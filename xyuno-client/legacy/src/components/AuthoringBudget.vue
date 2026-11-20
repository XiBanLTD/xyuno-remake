<script setup lang="ts">
import { computed, ref } from 'vue';
import type { RoleCard } from '../types';
import { CHARACTER_CARD_LIMIT } from '../../shared/work-budget.mjs';
import { authoringBreakdown as characterCardBreakdown } from '../services/authoring-budget';
const props = defineProps<{ card: RoleCard }>();
const dialog = ref<HTMLDialogElement>();
const labels: Record<string,string> = {identity:'角色人设',personality:'性格（遗留字段）',scenario:'故事简介（遗留字段）',opening:'开场白',characterName:'角色名称',storyTitle:'故事名称（遗留字段）',plotRules:'故事走向',replyStyle:'回复风格',outputRules:'输出规范',before:'前置状态栏',after:'后置状态栏',age:'主角年龄','player.name':'玩家称呼','player.gender':'玩家性别','player.description':'玩家设定',variables:'状态栏变量'};
const displayLabels: Record<string, string> = { name: '作品名称', subtitle: '一句话介绍', introduction: '作品简介', authorNote: '作者的话' };
function label(field:string) { const parts=field.split('.'); return displayLabels[field] || labels[field] || (parts[0]==='supportingRoles' ? '配角 '+(Number(parts[1])+1)+' '+(({name:'角色名称',description:'角色人设',age:'年龄'} as Record<string,string>)[parts[2]] || parts[2]) : parts[0]==='commands' ? '指令 '+(Number(parts[1])+1)+'（遗留字段）' : field); }
const rows=computed(()=>Object.entries(characterCardBreakdown(props.card)).map(([key,count])=>({key,count,label:label(key),page:key in displayLabels ? '展示信息' : ['opening','before','after','outputRules','plotRules','replyStyle','variables','scenario','storyTitle'].includes(key)||key.startsWith('commands.')?'故事设定':'角色设定'})));
const total=computed(()=>rows.value.reduce((sum,row)=>sum+row.count,0));
</script>
<template>
  <button type="button" class="budget-detail-button quiet" :class="{ 'budget-over': total > CHARACTER_CARD_LIMIT }" :aria-label="'总Token预览：' + total + ' / ' + CHARACTER_CARD_LIMIT + '，查看逐字段明细'" aria-haspopup="dialog" @click="dialog?.showModal()">总Token预览：{{ total }}/{{ CHARACTER_CARD_LIMIT }}</button>
  <Teleport to="body"><dialog ref="dialog" class="dialog glass budget-dialog" aria-labelledby="budget-title"><h2 id="budget-title">Token 明细</h2><p>统计创作者填写的内容，每个 UTF-16 字符计 1；不含系统模板。这是产品预算，不等于模型计费 Token，最多 8000。展示信息计入预览，但不送入模型。</p><section v-for="page in ['展示信息','角色设定','故事设定']" :key="page"><h3>{{ page }}</h3><dl><template v-for="row in rows.filter(row=>row.page===page)" :key="row.key"><dt>{{ row.label }}</dt><dd>{{ row.count }}</dd></template></dl></section><p>总计：{{ total }} / {{ CHARACTER_CARD_LIMIT }}</p><button type="button" class="button" @click="dialog?.close()">关闭</button></dialog></Teleport>
</template>
<style scoped>
.budget-detail-button.budget-detail-button { display: block; padding: 0; min-width: max-content; flex: 1 0 auto; white-space: nowrap; min-height: 44px; text-align: left; font-size: var(--text-12); }
.budget-over { color: var(--danger-text); }
.budget-dialog { max-height: 80dvh; overflow: auto; padding: 24px; }
.budget-dialog::backdrop { background: var(--scrim, rgb(0 0 0 / .4)); }
.budget-dialog h2 { font-size: var(--text-18); }
.budget-dialog h3 { font-size: var(--text-15); }
.budget-dialog p, .budget-dialog dl { font-size: var(--text-13); }
.budget-dialog dl { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 8px; }
.budget-dialog dd { margin: 0; }
</style>
