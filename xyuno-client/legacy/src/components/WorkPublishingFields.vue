<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Plus, X } from '@lucide/vue';
import type { RoleCard } from '../types';
import { publicationVisibilityOptions, type PublicationVisibility } from '../services/publication-visibility';
const props = defineProps<{ role: RoleCard; busy: boolean; visibility: PublicationVisibility; minimal?: boolean }>();
const emit = defineEmits<{ 'update:visibility': [value: PublicationVisibility] }>();
const visibility = computed({ get: () => props.visibility, set: (value: PublicationVisibility) => emit('update:visibility', value) });
const showTagPicker = ref(false);
const cardTypes = [['single', '单人卡'], ['story', '故事卡']] as const;
const shortVisibilityLabels: Record<string, string> = { public: '公开', unlisted: '仅链接可见', private: '仅本地' };
const categoryOptions = [
  '近代现代',
  '架空历史',
  '幻想未来',
  '仙侠古风',
];
const categories = computed(() => props.role.categories || []);
const visibleCategories = computed(() => [
  ...new Set([...categoryOptions, ...categories.value]),
]);
const recommendedTags = [
  '剧情向',
  '慢热',
  '温柔',
  '日常陪伴',
  '悬疑冒险',
  '奇幻成长',
  '多人互动',
  '高自由度',
];
const customTag = ref('');
const tagMessage = ref('');
const TAG_LIMIT = 6;
watch(() => props.role.id, () => { showTagPicker.value = false; customTag.value = ''; tagMessage.value = ''; });

function toggleCategory(category: string) {
  if (props.busy) return;
  props.role.categories = categories.value.includes(category) ? [] : [category];
}
function toggleTag(tag: string) {
  if (props.busy) return;
  tagMessage.value = '';
  props.role.tags = props.role.tags.includes(tag)
    ? props.role.tags.filter((item) => item !== tag)
    : props.role.tags.length >= TAG_LIMIT
      ? (tagMessage.value = '最多可选 6 个标签。', props.role.tags)
      : [...props.role.tags, tag];
}
function addCustomTag() {
  if (props.busy) return;
  const value = customTag.value.trim();
  tagMessage.value = '';
  if (!value) return;
  if (props.role.tags.includes(value)) {
    tagMessage.value = '已添加过。';
    return;
  }
  if (props.role.tags.length >= TAG_LIMIT) {
    tagMessage.value = '最多可选 6 个标签。';
    return;
  }
  props.role.tags = [...props.role.tags, value];
  customTag.value = '';
}

</script>
<template>
          <section class="glass advanced-section display-settings" aria-label="发布设置">
            <fieldset class="display-options display-compact-options">
              <legend>卡片类型</legend>
              <div class="display-option-grid">
                <label v-for="[value, label] in cardTypes" :key="value"><input v-model="role.cardType" name="cardType" type="radio" :value="value" :disabled="busy" /><span>{{ label }}</span></label>
              </div>
            </fieldset>
            <fieldset class="display-options display-compact-options">
              <legend>作品分类</legend>
              <div class="display-option-grid">
                <label v-for="category in visibleCategories" :key="category"><input type="radio" name="category" :checked="categories.includes(category)" :disabled="busy" @change="toggleCategory(category)" /><span>{{ category }}</span></label>
              </div>
            </fieldset>
            <div class="display-tags">
              <span class="display-label">作品标签 <small v-if="!minimal">最多 6 个</small></span>
              <div class="advanced-chips" aria-label="已选标签">
                <button v-for="tag in role.tags" :key="tag" type="button" class="display-tag" :aria-label="'移除标签 ' + tag" :disabled="busy" @click="toggleTag(tag)">{{ tag }}<X :size="18" aria-hidden="true" /></button>
                <button type="button" class="button" aria-label="添加标签" :aria-expanded="showTagPicker" aria-controls="display-tag-picker" :disabled="busy || role.tags.length >= 6" @click="showTagPicker = !showTagPicker"><Plus :size="18" aria-hidden="true" />添加标签</button>
              </div>
              <div v-if="showTagPicker" id="display-tag-picker" class="advanced-tag-picker display-tag-panel" role="group" aria-label="推荐标签">
                <div class="display-recommended-tags">
                  <span v-if="!minimal" class="advanced-help">推荐标签</span>
                  <div>
                    <button v-for="tag in recommendedTags" :key="tag" type="button" class="display-tag-option" :class="{ selected: role.tags.includes(tag) }" :aria-pressed="role.tags.includes(tag)" :disabled="busy || (!role.tags.includes(tag) && role.tags.length >= 6)" @click="toggleTag(tag)">{{ tag }}</button>
                  </div>
                </div>
                <div class="display-custom-tag">
                  <input id="display-custom-tag-input" aria-label="输入标签" v-model="customTag" maxlength="12" placeholder="输入标签" :disabled="busy || role.tags.length >= 6" @keydown.enter.prevent="addCustomTag" />
                  <button type="button" class="display-add-tag" aria-label="添加自定义标签" :disabled="busy || role.tags.length >= 6" @click="addCustomTag"><Plus :size="16" aria-hidden="true" /></button>
                </div>
                <p v-if="tagMessage" class="advanced-help" role="status">{{ tagMessage }}</p>
              </div>
            </div>
              <fieldset class="display-options display-compact-options">
              <legend>作品来源</legend>
              <div class="display-option-grid"><label><input v-model="role.source" type="radio" name="source" value="original" :disabled="busy" />原创</label><label><input v-model="role.source" type="radio" name="source" value="adapted" :disabled="busy" />非原创</label></div>
            </fieldset>
            <fieldset class="display-options display-visibility">
              <legend>作品可见性</legend>
              <label v-for="option in publicationVisibilityOptions" :key="option.value" :aria-label="option.label"><input v-model="visibility" type="radio" name="visibility" :value="option.value" :disabled="busy" />{{ shortVisibilityLabels[option.value] }}</label>
            </fieldset>
          </section>
</template>
<style scoped>
.display-settings :is(.display-label, legend) { color: var(--ink); font-size: var(--text-13); font-weight: 400; }
.display-settings .display-tags .button { height: 36px; min-height: 36px; border-radius: 14px; font-size: var(--text-13); }
.display-tags .display-label { justify-content: space-between; }
.display-tags .display-label small { margin-left: auto; color: var(--muted); font-size: var(--text-12); font-weight: 400; }
.display-compact-options .display-option-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 1.5cqi;
}
.display-compact-options label, .display-visibility label {
  position: relative;
  min-height: 3.4em;
  padding: 1.5cqi;
  white-space: nowrap;
}
.display-compact-options label { flex: 0 0 auto; justify-content: center; }
.display-visibility {
  display: grid;
  grid-template-columns: repeat(3, max-content);
  justify-content: start;
  gap: 1cqi;
}
.display-visibility label { min-width: 0; width: auto; justify-content: center; white-space: nowrap; }
.display-options label,
.display-tags .display-tag,
.display-tags .button,
.display-tag-option {
  min-height: 2.6em;
  padding: .55em .9em;
  border: 0;
  border-radius: 11px;
  background: color-mix(in srgb, var(--surface) 72%, var(--paper));
  color: var(--muted);
  font-size: var(--text-12);
  line-height: 1.2;
}
.display-options label:has(:checked),
.display-tag-option.selected,
.display-tags .display-tag {
  color: var(--ink);
  background: var(--advanced-tint);
  font-weight: 600;
}
.display-options label:has(:focus-visible),
.display-tag-option:focus-visible,
.display-tags .display-tag:focus-visible,
.display-tags .button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.display-settings .display-tag-panel { display: grid; gap: 2cqi; }
.display-recommended-tags { display: grid; gap: 1cqi; }
.display-recommended-tags .advanced-help { margin: 0; }
.display-recommended-tags > div { display: flex; flex-wrap: wrap; gap: 1cqi; }
.display-tag-option:disabled { cursor: not-allowed; }
.display-custom-tag { display: flex; align-items: center; gap: 1cqi; }
.display-custom-tag label { flex: none; font-size: var(--text-12); color: var(--muted); }
.display-custom-tag input { font-size: var(--text-13); min-width: 0; flex: 1; min-height: 2.6em; padding: .55em .8em; border: 1px solid var(--line); border-radius: 13px; background: var(--surface); color: var(--button-ink, var(--ink)); }
:root[data-theme='dark'] .display-settings .display-custom-tag input::placeholder { color: var(--button-ink, var(--ink)); }
.display-add-tag { display: grid; place-items: center; min-width: 2.6em; min-height: 2.6em; border: 0; border-radius: 11px; background: var(--advanced-tint); color: var(--accent); }
.display-compact-options input, .display-visibility input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
}

</style>
