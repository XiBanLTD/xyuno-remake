<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue';
import RoleCardView from '../../../../packages/web-shared/src/components/RoleCard.vue';
import type { ProductRow } from '../../../../packages/web-shared/src/services/product';
import { navigate } from '../../../../packages/web-shared/src/store';
import { observePublicationLikes, publicationLikes } from '../services/publication-likes';

const props = defineProps<{ works: ProductRow[] }>();
const emit = defineEmits<{ error: [message: string] }>();
const queueLike = publicationLikes();
let active = true;
onBeforeUnmount(() => { active = false; });

function likeTarget(row: ProductRow) {
  return {
    id: row.id,
    get liked() { return row.liked; }, set liked(value) { row.liked = value; },
    get likeCount() { return row.like_count; }, set likeCount(value) { row.like_count = value; },
    get ownLikeCount() { return row.own_like_count; }, set ownLikeCount(value) { row.own_like_count = value; },
  };
}
const current = (row: ProductRow) => () => active && props.works.includes(row);
watch(() => props.works.slice(), (rows, previous) => {
  const existing = new Set(previous);
  for (const row of rows) {
    if (!existing.has(row) && row.kind === 'character') observePublicationLikes(likeTarget(row), current(row));
  }
}, { immediate: true });
function like(row: ProductRow, cancel = false) {
  return queueLike(likeTarget(row), cancel, current(row), message => emit('error', message));
}
</script>

<template>
  <div class="discovery-grid">
    <template v-for="item in works" :key="item.id">
      <RoleCardView
        v-if="item.kind === 'character'"
        :role="{ ...item.content, name: item.name, id: item.id, tags: item.content.tags || [] }"
        variant="discover" status=""
        :heat="Number(item.heat)" :featured="item.featured"
        :like-count="item.like_count" :liked="item.liked"
        @open="navigate({ page: 'cardDetail', id: item.id, tab: 'public' })"
        @like="like(item, $event)"
      />
      <button v-else class="glass studio-work-card"
        @click="navigate({ page: 'novelDetail', id: item.id, tab: 'public' })">
        <span class="studio-work-image">
          <img v-if="item.content?.cover" :src="item.content.cover" alt="" />
          <span v-else>{{ item.name.slice(0, 1) }}</span>
        </span>
        <span class="studio-work-body">
          <strong>{{ item.name }}</strong>
          <span class="muted">{{ item.content?.introduction }}</span>
        </span>
      </button>
    </template>
  </div>
</template>
