<script setup lang="ts">
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import CollapsibleSearch from './CollapsibleSearch.vue';
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { BookOpen, Library, Plus, Check, X, FolderInput, Pencil, BookmarkMinus, Trash2 } from '@lucide/vue';
import { app, back, businessClient, navigate, uid } from '../../../../packages/web-shared/src/store';
import { productList } from '../services/catalog';
import { shelves, useDelayedPlaceholder } from '../services/page-snapshots';
import { bookshelf, bookshelfTarget, type ShelfBook } from '../services/bookshelf';
import RoleCardView from '../../../../packages/web-shared/src/components/RoleCard.vue';
import type { RoleCard } from '../../../../packages/contracts/types';
import { observePublicationLikes, publicationLikes } from '../services/publication-likes';
import { mountShelfHolo } from '../services/shelf-holo';
import '../styles/bookshelf.css';

const albums = ref<any[]>([]), collections = ref<any[]>([]), publications = ref<any[]>([]);
const error = ref(''), loading = ref(false), saving = ref(false);
const search = ref(''), organizing = ref(false);
const likes = publicationLikes();
const name = ref('');
const mode = computed(() => app.route.page === 'favorites' ? 'likes' : app.route.page === 'history' ? 'history' : 'collections');
const dialog = ref<HTMLDialogElement>();
const modal = ref<'' | 'album' | 'book'>('');
const albumId = ref(''), bookKey = ref(''), selectedAlbum = ref(''), confirming = ref(false);
const editing = computed(() => albums.value.find(row => row.id === albumId.value));
const selectedBook = computed(() => books.value.find(book => book.key === bookKey.value));
let opener: HTMLElement | undefined, oldOverflow: string | undefined;
async function showModal(kind: 'album' | 'book') {
  opener = document.activeElement as HTMLElement;
  modal.value = kind; confirming.value = false; error.value = '';
  await nextTick();
  if (modal.value !== kind || !dialog.value || dialog.value.open) return;
  oldOverflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden';
  dialog.value.showModal();
}
function closeModal(force = false) {
  if (saving.value && !force) return;
  const wasOpen = !!modal.value, returnTo = opener, owner = app.key, page = app.route.page;
  dialog.value?.close(); modal.value = ''; confirming.value = false;
  if (oldOverflow !== undefined) { document.documentElement.style.overflow = oldOverflow; oldOverflow = undefined; }
  if (wasOpen) void nextTick(() => {
    if (modal.value || app.key !== owner || app.route.page !== page || !library.value?.isConnected) return;
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    else library.value.querySelector<HTMLButtonElement>('.shelf-organize-toggle')?.focus({ preventScroll: true });
  });
  if (!force && app.route.page === 'albumCreate') navigate('shelf');
}
function openAlbum(id = '') {
  albumId.value = id;
  const album = albums.value.find(row => row.id === id);
  name.value = album?.name || '';
  void showModal('album');
}
function openBook(book: ShelfBook) {
  bookKey.value = book.key; selectedAlbum.value = bookAlbum(book);
  void showModal('book');
}
onBeforeUnmount(() => closeModal(true));
let epoch = 0;
onBeforeUnmount(() => epoch++);
function scope() { const version = epoch, owner = app.key; return () => version === epoch && owner === app.key; }
const books = computed<ShelfBook[]>(() => {
  if (mode.value === 'collections') return bookshelf(app.data, businessClient()?.works || new Map(), collections.value, publications.value).map(book => reactive(book));
  return collections.value.map(row => reactive({ key: row.id, name: row.name || '内容已不可用',
    card: { ...row.content, id: row.publication_id || row.id, name: row.name || '内容已不可用', cover: row.cover || '', tags: row.content?.tags || [], featured: !!row.featured } as RoleCard,
    author: row.author_name || '创作者', publicationId: row.id, heat: Number(row.heat) || 0,
    likes: { id: row.id, likeCount: Number(row.like_count) || 0, ownLikeCount: Number(row.own_like_count) || 0, liked: !!row.liked },
    kind: row.kind, collections: [], available: row.available !== false, updatedAt: row.created_at || '',
    target: { page: row.kind === 'character' ? 'cardDetail' : 'novelDetail', id: row.publication_id || row.id, tab: 'public' } }));
});
const visible = computed(() => books.value.filter(book => book.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())));
const placeholder = useDelayedPlaceholder(() => loading.value && !books.value.length);
const groups = computed(() => {
  const options = mode.value === 'collections' ? [{ id: '', name: '未分组' }, ...albums.value.map(album => ({ id: album.id, name: album.name }))] : [{ id: '', name: mode.value === 'likes' ? '赞过的卡片' : '最近翻阅' }];
  return options.map(group => {
    const items = visible.value.filter(book => mode.value !== 'collections' || book.collections.some(row => (row.album_id || '') === group.id));
    return { ...group, items, rows: Array.from({ length: Math.ceil(items.length / 3) }, (_, index) => items.slice(index * 3, index * 3 + 3)) };
  }).filter(group => group.items.length || (organizing.value && group.id));
});
const library = ref<HTMLElement>();
const shelfMotion = computed(() => app.route.page === 'shelf' && !app.data.preferences.reducedMotion);
watch([library, shelfMotion], ([root, enabled], _, cleanup) => {
  if (root && enabled) cleanup(mountShelfHolo(root));
}, { flush: 'post' });
const cardSizer = new ResizeObserver(entries => {
  for (const entry of entries) (entry.target as HTMLElement).style.setProperty('--shelf-card-scale', String(entry.contentRect.width / 210));
});
watch([library, groups], () => {
  cardSizer.disconnect();
  library.value?.querySelectorAll<HTMLElement>('.shelf-book').forEach(book => {
    book.style.setProperty('--shelf-card-scale', String(book.clientWidth / 210));
    cardSizer.observe(book);
  });
}, { flush: 'post' });
onBeforeUnmount(() => cardSizer.disconnect());
watch(books, rows => { const current = scope(); for (const book of rows) if (book.likes.id) observePublicationLikes(book.likes, () => current() && books.value.includes(book)); });
function like(book: ShelfBook, cancel = false) {
  if (!book.available || !book.likes.id) return;
  const current = scope(); void likes(book.likes, cancel, () => current() && books.value.includes(book), message => { error.value = message; });
}
async function fetchLibrary() {
  const client = businessClient();
  if (!client) return { a: [], c: [], p: [] };
  const [a, c, p] = await Promise.all([
    productList('/library/albums'),
    productList(mode.value === 'likes' ? '/library/likes' : mode.value === 'history' ? '/library/history' : '/library/collections'),
    mode.value === 'collections' ? client.list('/publications?view=directory') : Promise.resolve([]),
  ]);
  return { a, c, p };
}
function apply(result: Awaited<ReturnType<typeof fetchLibrary>>) {
  albums.value = result.a; collections.value = result.c; publications.value = result.p;
  shelves.set(mode.value, result);
}
async function load() {
  ++epoch;
  const current = scope(); loading.value = true; error.value = ''; saving.value = false;
  const cached = shelves.get(mode.value);
  albums.value = cached?.a ?? []; collections.value = cached?.c ?? []; publications.value = cached?.p ?? [];
  try {
    const result = await fetchLibrary();
    if (!current()) return;
    apply(result);
    if (app.route.page === 'albumCreate' && !modal.value) openAlbum(app.route.id || '');
  } catch (e) { if (current()) error.value = (e as Error).message; }
  finally { if (current()) loading.value = false; }
}
watch(() => [app.key, app.route.page, app.route.id], () => {
  closeModal(true); search.value = ''; organizing.value = app.route.page === 'albumManage';
  void load();
}, { immediate: true });
// Retain the same operation ID after a lost response; a retry must not create
// another album. A successful write can still have a failed list refresh.
const pendingWrites = new Map<string, string>();
type Write = { path: string; method: string; body?: Record<string, unknown> };
function mutate(path: string, method: string, body: Record<string, unknown> = {}, done?: () => void) {
  return mutateAll([{ path, method, body }], done);
}
async function mutateAll(operations: Write[], done?: () => void) {
  if (saving.value || loading.value) return;
  const current = scope(), client = businessClient();
  if (!client) return;
  const completed: string[] = [];
  saving.value = true; error.value = '';
  try {
    for (const { path, method, body = {} } of operations) {
      const key = JSON.stringify([app.key, path, method, body]);
      const requestId = pendingWrites.get(key) || uid(); pendingWrites.set(key, requestId);
      await client.write(path, method, body, requestId);
      if (!current()) return;
      completed.push(key);
    }
    if (!current()) return;
    const result = await fetchLibrary();
    if (!current()) return;
    apply(result); completed.forEach(key => pendingWrites.delete(key)); done?.();
  } catch (e) { if (current()) error.value = (e as Error).message; }
  finally { if (current()) saving.value = false; }
}
function save() {
  if (!name.value.trim()) return;
  if (albumId.value && !editing.value) { error.value = '这本卡册已不存在，请返回重新加载。'; return; }
  void mutate('/library/albums' + (editing.value ? '/' + editing.value.id : ''), editing.value ? 'PATCH' : 'POST',
    { name: name.value.trim() }, () => closeModal(true));
}
function move() {
  const book = selectedBook.value;
  if (!book || selectedAlbum.value === 'mixed') return;
  if (book.collections.length) void mutateAll(book.collections.map(row => ({ path: '/library/collections/' + row.id, method: 'PATCH', body: { album_id: selectedAlbum.value || null } })), () => closeModal(true));
}
function bookAlbum(book: ShelfBook) {
  const ids = new Set(book.collections.map(row => row.album_id || ''));
  return ids.size > 1 ? 'mixed' : [...ids][0] || '';
}
function uncollect(book: ShelfBook) {
  void mutateAll(book.collections.map(row => ({ path: '/library/collections/' + row.id, method: 'DELETE' })), () => closeModal(true));
}
function open(book: ShelfBook) {
  if (!book.available) return;
  const target = bookshelfTarget(book, app.data, businessClient()?.works || new Map());
  if (target.page === 'chatRoom' || target.page === 'reader') app.currentSessionId = target.id || '';
  navigate(target);
}
</script>

<template>
  <section ref="library" class="collection-view book-library stack" aria-label="卡册">
    <header class="page-heading">
      <div><span class="eyebrow page-ornament" lang="en" aria-hidden="true">STORIES TO KEEP</span>
        <h1>{{ mode === 'likes' ? '赞过的卡片' : mode === 'history' ? '最近翻阅' : '卡册' }}</h1>
      </div><div class="shelf-header-actions">
        <span id="shelf-search-trigger" class="search-trigger-slot" />
        <button v-if="mode === 'collections'" type="button" class="icon-button shelf-organize-toggle" :aria-pressed="organizing" :aria-label="organizing ? '完成整理' : '整理卡册'" :title="organizing ? '完成整理' : '整理卡册'" @click="organizing = !organizing"><Check v-if="organizing" :size="20" /><Library v-else :size="20" /></button>
        <BackButton v-if="mode !== 'collections'" @click="back" />
      </div>
    </header>
    <div v-if="error && !modal" class="status-banner" role="alert">{{ error }}<button type="button" class="quiet" :disabled="saving" @click="load">重新加载</button></div>
    <CollapsibleSearch :key="app.key + app.route.page" v-model="search" target="shelf-search-trigger" label="搜索卡片" trigger-label="搜索卡片" placeholder="搜索卡片名称" />
    <div v-if="placeholder" class="shelf-placeholder" role="status" aria-label="正在加载卡册">
      <i v-for="i in 6" :key="i"/>
    </div>
    <section v-if="organizing" class="shelf-management" aria-label="整理卡册">
      <span class="muted">{{ albums.length }} 个分组</span>
      <button type="button" class="button shelf-add-group" :disabled="loading || saving" @click="openAlbum()"><Plus :size="17" />添加分组</button>
    </section>
      <section v-for="group in groups" :key="group.id" class="shelf-section" :aria-label="group.name">
        <header v-if="group.id || mode !== 'collections'" class="shelf-section-heading"><h2>{{ group.name }}</h2><button v-if="organizing && group.id" type="button" class="icon-button shelf-edit-group" :disabled="saving" :aria-label="'编辑分组 ' + group.name" @click="openAlbum(group.id)"><Pencil :size="17" /></button><span class="muted">{{ group.items.length }} 张</span></header>
        <div v-for="(row, index) in group.rows" :key="index" class="shelf-row">
          <div class="shelf-stage">
            <article v-for="book in row" :key="book.key" class="shelf-book" :data-shelf-key="book.key">
              <RoleCardView :role="book.card" variant="discover" status="" :source-label="book.author" :heat="book.heat" :featured="book.card.featured" :like-count="book.likes.likeCount" :liked="book.likes.liked" :like-disabled="!book.likes.id" :disabled="!book.available" :managed-holo="app.route.page === 'shelf'" :holo="!app.data.preferences.reducedMotion" @open="open(book)" @like="cancel => like(book, cancel)" />
            </article>
            <div class="shelf-rail" aria-hidden="true" />
          </div>
          <div v-if="organizing" class="shelf-organize-list">
            <button v-for="book in row" :key="book.key" type="button" class="button shelf-organize-card" :disabled="saving || loading" :aria-label="'整理 ' + book.name" aria-haspopup="dialog" @click="openBook(book)">
              <FolderInput :size="13" aria-hidden="true" /><span>更换分组</span>
            </button>
          </div>
        </div>
      </section>
      <section v-if="!loading && !error && !visible.length" class="shelf-empty"><BookOpen :size="32" aria-hidden="true" /><h2>{{ search ? '没有匹配的收藏' : '还没有收藏卡片' }}</h2><button type="button" class="button" @click="navigate('discover')">去发现</button></section>
    <Teleport to="body">
      <dialog ref="dialog" class="glass shelf-dialog" aria-labelledby="shelf-dialog-title" @cancel.prevent="closeModal()">
        <template v-if="modal">
          <header class="shelf-dialog-heading">
            <span class="shelf-dialog-symbol" aria-hidden="true"><BookmarkMinus v-if="confirming && modal === 'book'" :size="17" /><Library v-else :size="17" /></span>
            <h2 id="shelf-dialog-title">{{ confirming ? (modal === 'book' ? '取消收藏' : '删除分组') : modal === 'album' ? (albumId ? '编辑分组' : '添加分组') : '更换分组' }}</h2>
            <button type="button" class="icon-button" :disabled="saving" aria-label="关闭浮窗" @click="closeModal()"><X :size="18" /></button>
          </header>
          <p v-if="error" class="shelf-dialog-error" role="alert">{{ error }}</p>
          <template v-if="confirming">
            <p class="shelf-dialog-description">{{ modal === 'book' ? '将「' + selectedBook?.name + '」移出卡册？作品和已有对话都会保留。' : '删除「' + editing?.name + '」？卡片会回到未分组，作品和已有对话都会保留。' }}</p>
            <div class="shelf-dialog-actions">
              <button type="button" class="button danger" :disabled="saving" @click="modal === 'book' ? selectedBook && uncollect(selectedBook) : mutate('/library/albums/' + albumId, 'DELETE', {}, () => closeModal(true))">{{ saving ? '处理中…' : modal === 'book' ? '确认取消收藏' : '确认删除分组' }}</button>
              <button type="button" class="shelf-keep-action" :disabled="saving" @click="confirming = false">保留</button>
            </div>
          </template>
          <form v-else-if="modal === 'album'" class="shelf-dialog-form" @submit.prevent="save">
            <label class="field">分组名称<input v-model="name" :disabled="saving" maxlength="50" required autofocus placeholder="给喜欢的故事起个分组名" /></label>
            <button type="submit" class="button primary" :disabled="saving || !name.trim()">{{ saving ? '保存中…' : '保存分组' }}</button>
            <button v-if="albumId" type="button" class="shelf-remove-action" :disabled="saving" @click="confirming = true"><Trash2 :size="17" />删除分组</button>
          </form>
          <form v-else class="shelf-dialog-form" @submit.prevent="move">
            <p class="shelf-dialog-description shelf-selected-book">{{ selectedBook?.name }}</p>
            <fieldset class="shelf-group-options" :disabled="saving"><legend>选择分组</legend>
              <label v-for="option in [{ id: '', name: '未分组' }, ...albums]" :key="option.id" class="button shelf-group-option" :class="{ selected: selectedAlbum === option.id }">
                <input v-model="selectedAlbum" type="radio" name="shelf-group" :value="option.id" /><Library :size="18" aria-hidden="true" /><span>{{ option.name }}</span><Check v-if="selectedAlbum === option.id" :size="18" aria-hidden="true" />
              </label>
            </fieldset>
            <button type="submit" class="button primary" :disabled="saving || !selectedBook || selectedAlbum === 'mixed' || selectedAlbum === bookAlbum(selectedBook)">{{ saving ? '保存中…' : '保存分组' }}</button>
            <button type="button" class="shelf-remove-action" :disabled="saving || !selectedBook" @click="confirming = true"><BookmarkMinus :size="17" />取消收藏</button>
          </form>
        </template>
      </dialog>
    </Teleport>
  </section>
</template>
<style scoped>
.shelf-placeholder { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:24px 12px; }
.shelf-placeholder i { background:var(--line); aspect-ratio:2/3; border-radius:8px; }
</style>
