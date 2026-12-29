<script setup lang="ts">
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import { operationError } from '../../../../packages/web-shared/src/services/error-feedback';
import DevelopmentButton from '../components/DevelopmentButton.vue';
import { showDevelopmentNotice } from '../services/development-notice';
import { computed, ref, watch } from 'vue';
import {
  ArrowRight,
  BookOpen,
  Bookmark,
  Folder,
  FolderPlus,
  Pencil,
  Plus,
  Search,
  Trash2,
} from '@lucide/vue';
import {
  app,
  navigate,
  back,
  notify,
  persist,
  toggleCollection,
  uid,
} from '../../../../packages/web-shared/src/store';
import type { Album, RoleCard } from '../../../../packages/contracts/types';
import '../styles/studio.css';
import ProductLibrary from '../components/ProductLibrary.vue';
import RoleCardView from '../../../../packages/web-shared/src/components/RoleCard.vue';

const search = ref(''),
  selected = ref('all'),
  kind = ref<'all' | 'role' | 'story'>('all');
const name = ref(''),
  description = ref(''),
  error = ref(''),
  saving = ref(false),
  removing = ref('');
const editing = computed(() =>
  app.data.albums.find((item) => item.id === app.route.id),
);
const isEditor = computed(() => app.route.page === 'albumCreate');
const isManagement = computed(() => app.route.page === 'albumManage');
const contents = computed(() =>
  app.data.collections.map((item) => ({
    entry: item,
    content:
      item.kind === 'role'
        ? app.data.roles.find((role) => role.id === item.contentId)
        : app.data.stories.find((story) => story.id === item.contentId),
  })),
);
const shown = computed(() =>
  contents.value.filter(
    (item) =>
      (selected.value === 'all' || item.entry.albumId === selected.value) &&
      (kind.value === 'all' || item.entry.kind === kind.value) &&
      [
        item.content?.name || '已不可用的内容',
        item.content?.subtitle || '',
        ...(item.content?.tags || []),
      ]
        .join(' ')
        .toLocaleLowerCase()
        .includes(search.value.trim().toLocaleLowerCase()),
  ),
);
const groupCount = (key: string) =>
  app.data.collections.filter((item) => item.albumId === key).length;
watch(
  () => [app.route.page, app.route.id],
  () => {
    error.value = '';
    removing.value = '';
    name.value = editing.value?.name || '';
    description.value = editing.value?.description || '';
    if (app.route.page === 'bookshelf') kind.value = 'story';
    else kind.value = 'all';
  },
  { immediate: true },
);
watch(
  () => app.data,
  () => {
    selected.value = 'all';
    search.value = '';
    error.value = '';
    removing.value = '';
    name.value = editing.value?.name || '';
    description.value = editing.value?.description || '';
  },
);
async function saveAlbum() {
  if (!name.value.trim() || saving.value) return;
  if (
    app.data.albums.some(
      (item) =>
        item.id !== editing.value?.id && item.name === name.value.trim(),
    )
  ) {
    error.value = '已经有同名卡册，请换一个名字。';
    return;
  }
  saving.value = true;
  error.value = '';
  const owner = app.data,
    original = JSON.parse(JSON.stringify(app.data.albums)) as Album[];
  try {
    const item: Album = {
      id: editing.value?.id || uid(),
      name: name.value.trim(),
      description: description.value.trim(),
    };
    app.data.albums = [
      ...app.data.albums.filter((album) => album.id !== item.id),
      item,
    ];
    await persist();
    if (owner !== app.data) return;
    navigate({ page: 'albumManage' });
  } catch (e) {
    if (owner === app.data) {
      app.data.albums = original;
      error.value = operationError(e);
    }
  } finally {
    saving.value = false;
  }
}
async function deleteAlbum(key: string) {
  if (saving.value) return;
  saving.value = true;
  error.value = '';
  const owner = app.data,
    oldAlbums = JSON.parse(JSON.stringify(app.data.albums)),
    oldCollections = JSON.parse(JSON.stringify(app.data.collections));
  try {
    app.data.albums = app.data.albums.filter((item) => item.id !== key);
    app.data.collections = app.data.collections.map((item) =>
      item.albumId === key ? { ...item, albumId: '' } : item,
    );
    await persist();
    if (owner !== app.data) return;
    if (selected.value === key) selected.value = 'all';
    removing.value = '';
  } catch (e) {
    if (owner === app.data) {
      app.data.albums = oldAlbums;
      app.data.collections = oldCollections;
      error.value = operationError(e);
    }
  } finally {
    saving.value = false;
  }
}
async function move(contentId: string, type: 'role' | 'story', event: Event) {
  const entry = app.data.collections.find(
    (item) => item.contentId === contentId && item.kind === type,
  );
  if (!entry) return;
  const before = entry.albumId;
  entry.albumId = (event.target as HTMLSelectElement).value;
  try {
    await persist();
  } catch (e) {
    entry.albumId = before;
    error.value = operationError(e);
  }
}
async function remove(contentId: string, type: 'role' | 'story') {
  try {
    await toggleCollection(contentId, type);
  } catch (e) {
    error.value = operationError(e);
  }
}
</script>

<template>
  <ProductLibrary v-if="app.businessMode" />
  <div v-else class="collection-view stack">
    <header class="page-heading">
      <div>
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">KEEP STORIES CLOSE</span>
        <h1>
          {{
            isEditor
              ? editing
                ? '编辑卡册'
                : '新建卡册'
              : isManagement
                ? '整理我的卡册'
                : app.route.page === 'bookshelf'
                  ? '我的书架'
                  : '我的卡册'
          }}
        </h1>
        <p class="muted">把想再遇见的人，与想再走一遍的故事，留在这里。</p>
      </div>
      <BackButton @click="back" />
    </header>
    <p v-if="error" class="studio-alert status-banner" role="alert">{{ error }}</p>
    <section v-if="!app.authenticated" class="glass panel empty-state">
      <Bookmark :size="30" />
      <h2>连接后找回你的收藏</h2>
      <button class="button primary" @click="navigate({ page: 'login' })">
        登录
      </button>
    </section>
    <form v-validate
      v-else-if="isEditor"
      class="glass panel stack collection-form"
      @submit.prevent="showDevelopmentNotice"
    >
      <span class="studio-symbol"><FolderPlus :size="24" /></span
      ><label class="field"
        >卡册名称<input
          v-model="name"
          maxlength="40"
          required
          placeholder="为这份收藏取个名字" /></label
      ><label class="field"
        >简单介绍<textarea
          v-model="description"
          maxlength="240"
          rows="4"
          placeholder="为什么想把它们放在一起？"
        />
      </label>
      <div class="toolbar">
        <button class="button quiet" type="button" @click="back">取消</button
        ><DevelopmentButton class="button primary">
          {{ saving ? '保存中' : '保存卡册' }}<ArrowRight :size="16" />
        </DevelopmentButton>
      </div>
    </form>
    <section v-else-if="isManagement" class="glass panel stack">
      <div class="collection-toolbar">
        <h2>{{ app.data.albums.length }} 本卡册</h2>
        <DevelopmentButton
          class="button primary"
        >
          <Plus :size="16" />新建卡册
        </DevelopmentButton>
      </div>
      <article
        v-for="album in app.data.albums"
        :key="album.id"
        class="collection-album-row"
      >
        <span class="studio-symbol"><Folder :size="21" /></span>
        <div>
          <h3>{{ album.name }}</h3>
          <p>
            {{ groupCount(album.id) }} 项内容{{
              album.description ? ' · ' + album.description : ''
            }}
          </p>
          <div v-if="removing === album.id" class="studio-delete-confirm">
            <p>删除卡册后，收集的内容会移到未分组。</p>
            <button
              class="button"
              :disabled="saving"
              @click="deleteAlbum(album.id)"
            >
              确认删除</button
            ><button class="button quiet" @click="removing = ''">取消</button>
          </div>
        </div>
        <DevelopmentButton
          class="icon-button"
          :aria-label="'编辑 ' + album.name"
        >
          <Pencil :size="16" /></DevelopmentButton
        ><DevelopmentButton
          class="icon-button"
          :aria-label="'删除 ' + album.name"
        >
          <Trash2 :size="16" />
        </DevelopmentButton>
      </article>
      <div v-if="!app.data.albums.length" class="empty-state">
        <Folder :size="32" />
        <p class="muted">还没有创建卡册。未分组中的内容依然保留。</p>
      </div>
      <button class="button quiet" @click="navigate({ page: 'shelf' })">
        返回全部收藏<ArrowRight :size="16" />
      </button>
    </section>
    <template v-else>
      <div class="collection-toolbar">
        <nav class="segmented" aria-label="收藏类型">
          <button :class="{ active: kind === 'all' }" @click="kind = 'all'">
            全部</button
          ><button :class="{ active: kind === 'role' }" @click="kind = 'role'">
            角色</button
          ><button
            :class="{ active: kind === 'story' }"
            @click="kind = 'story'"
          >
            故事
          </button>
        </nav>
        <DevelopmentButton class="button quiet">
          <Folder :size="16" />管理卡册
        </DevelopmentButton>
      </div>
      <label class="field"
        ><span class="muted"><Search :size="14" /> 搜索收藏</span
        ><input v-model="search" maxlength="100" placeholder="名称、简介或标签"
      /></label>
      <nav class="collection-group-strip" aria-label="卡册分组">
        <button
          class="button"
          :class="{ primary: selected === 'all' }"
          @click="selected = 'all'"
        >
          全部 {{ app.data.collections.length }}</button
        ><button
          class="button"
          :class="{ primary: selected === '' }"
          @click="selected = ''"
        >
          未分组 {{ groupCount('') }}</button
        ><button
          v-for="album in app.data.albums"
          :key="album.id"
          class="button"
          :class="{ primary: selected === album.id }"
          @click="selected = album.id"
        >
          {{ album.name }} {{ groupCount(album.id) }}
        </button>
      </nav>
      <div v-if="shown.length" class="card-grid">
        <RoleCardView
          v-for="item in shown.filter((entry) => entry.entry.kind === 'role' && entry.content)"
          :key="item.entry.kind + item.entry.contentId"
          :role="item.content as RoleCard"
          variant="shelf"
          @open="navigate({ page: 'cardDetail', id: item.entry.contentId })"
        >
          <template #actions>
            <div class="field collection-role-select"
              >所属卡册<DevelopmentButton class="button" aria-label="移动所属卡册">{{ app.data.albums.find(album => album.id === item.entry.albumId)?.name || '未分组' }}</DevelopmentButton></div
            ><DevelopmentButton class="button quiet">
              <Bookmark :size="14" />移出卡册
            </DevelopmentButton>
          </template>
        </RoleCardView>
        <article
          v-for="item in shown.filter((entry) => entry.entry.kind === 'story' || !entry.content)"
          :key="item.entry.kind + item.entry.contentId"
          class="glass studio-work-card"
        >
          <button
            class="collection-cover"
            :disabled="!item.content"
            @click="
              navigate({
                page: item.entry.kind === 'role' ? 'cardDetail' : 'novelDetail',
                id: item.entry.contentId,
              })
            "
          >
            <img
              v-if="item.content?.cover"
              :src="item.content.cover"
              :alt="item.content.name"
            /><BookOpen
              v-else-if="item.entry.kind === 'story'"
              :size="32"
            /><span v-else>{{ item.content?.name.slice(0, 1) || '·' }}</span>
          </button>
          <div class="studio-work-body">
            <span class="badge">{{
              item.entry.kind === 'role' ? '角色' : '故事'
            }}</span>
            <h2>{{ item.content?.name || '内容已不可用' }}</h2>
            <p class="muted">
              {{
                item.content?.subtitle ||
                (!item.content ? '原内容已删除，收藏记录仍可整理。' : '')
              }}
            </p>
            <div class="field"
              >所属卡册<DevelopmentButton class="button" aria-label="移动所属卡册">{{ app.data.albums.find(album => album.id === item.entry.albumId)?.name || '未分组' }}</DevelopmentButton></div
            ><DevelopmentButton
              class="button quiet"
            >
              <Bookmark :size="14" />移出卡册
            </DevelopmentButton>
          </div>
        </article>
      </div>
      <section v-else class="glass panel empty-state">
        <Bookmark :size="30" />
        <h2>{{ search ? '没有找到匹配的内容' : '这里，留给下一次相遇' }}</h2>
        <p class="muted">
          {{
            search
              ? '换一个关键词试试。'
              : '在角色或故事详情中点击“加入卡册”，就能把它留在这里。'
          }}
        </p>
        <button class="button primary" @click="navigate({ page: 'discover' })">
          去发现<ArrowRight :size="16" />
        </button>
      </section>
    </template>
  </div>
</template>
