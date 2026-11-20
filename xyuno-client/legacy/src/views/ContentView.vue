<script setup lang="ts">
import BackButton from '../components/BackButton.vue';
import { isConversationUnavailable, operationError } from '../services/error-feedback';
import { startPublicationSession } from '../services/publication-session';
import { roleEditorTarget } from '../services/role-editor';
import WorkCollectionButton from '../components/WorkCollectionButton.vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  ArrowRight,
  BookOpen,
  ChevronRight,
  Feather,
  Flag,
  MessageCircle,
  Pencil,
  UserRound,
} from '@lucide/vue';
import {
  app,
  navigate,
  back,
  notify,
  openSession,
  businessClient,
  persist,
  reloadBusinessData,
} from '../store';
import '../styles/studio.css';
import type { RoleCard, Story } from '../types';
import Artwork from '../components/Artwork.vue';
import { productRequest } from '../services/product';
import PublicationLikeButton from '../components/PublicationLikeButton.vue';
import RoleDetail from '../components/RoleDetail.vue';
import { observePublicationLikes, publicationLikes } from '../services/publication-likes';
import { productList } from '../services/catalog';
import { publicationVisibilityOptions, publicationVisibilityKey, savedPublicationVisibility, type PublicationVisibility } from '../services/publication-visibility';

const error = ref('');
const detailClearance = ref(0);
const chatUnavailable = ref(false);
const visibility = ref<PublicationVisibility>('private');
const reportOpen = ref(false), reportText = ref(''), reportBusy = ref(false);
const publicationAuthorName = ref<string>();
const author = ref<any>(), relations = ref<any[]>([]), interactions = ref<any>(), comments = ref<any[]>([]), library = ref<any[]>([]), review = ref<any>(), commentText = ref(''), interacting = ref(false);
const ownAuthor = computed(() => !app.route.id || app.route.id === businessClient()?.account.account_id);
const shared = ref<RoleCard & Story & { kind: string }>(),
  publication = ref<any>(),
  publishing = ref(false),
  starting = ref(false),
  loading = ref(false),
  loadFailed = ref(false),
  publicationLoaded = ref(false);
const isPublic = computed(() => app.route.tab === 'public');
let epoch = 0;
function viewIsCurrent() {
  const attempt = epoch,
    owner = app.key,
    client = businessClient(),
    page = app.route.page,
    routeId = app.route.id,
    tab = app.route.tab;
  return () =>
    attempt === epoch &&
    owner === app.key &&
    client === businessClient() &&
    page === app.route.page &&
    routeId === app.route.id &&
    tab === app.route.tab;
}
onBeforeUnmount(() => {
  epoch++;
});
async function loadContent() {
  ++epoch;
  shared.value = undefined;
  publication.value = undefined;
  visibility.value = 'private';
  publishing.value = false;
  starting.value = false;
  publicationLoaded.value = false;
  loadFailed.value = false;
  loading.value = false;
  error.value = '';
  chatUnavailable.value = false;
  reportOpen.value = false;
  reportText.value = '';
  author.value = undefined;
  publicationAuthorName.value = undefined;
  interactions.value = undefined;
  comments.value = [];
  library.value = [];
  review.value = undefined;
  commentText.value = '';
  interacting.value = false;
  const client = businessClient(),
    routeId = app.route.id || (app.route.page === 'authorProfile' ? client?.account.account_id : '');
  if (!client || !routeId) return;
  const current = viewIsCurrent();
  loading.value = true;
  try {
    if (app.route.page === 'authorProfile') {
      const [profile, links] = await Promise.all([client.read('/authors/' + routeId), productList('/social/relations')]);
      if (current()) { author.value = profile; relations.value = links; }
    } else if (isPublic.value) {
      const { publication: row, interaction: state } = await client.read('/catalog/works/' + routeId + '/view');
      if (current())
        shared.value = {
          ...row.content,
          id: row.id,
          name: row.name,
          featured: !!row.featured,
          kind: row.kind,
          tags: row.content.tags || [],
          chapters: row.content.chapters || [],
          castIds: [],
          introduction: row.content.introduction || '',
          version: 1,
        };
      if (!current()) return;
      publicationAuthorName.value = row.author_name ?? undefined;
      // Sharing is available before the optional profile request completes.
      // Use the publication's identity immediately, then enrich its profile.
      author.value = row.author_id ? { id: row.author_id, name: row.author_name || '' } : undefined;
      const [notes, saved, profile, links] = await Promise.all([
        app.route.page === 'cardDetail' ? Promise.resolve([]) : productList('/catalog/works/' + routeId + '/comments'),
        app.route.page === 'cardDetail' ? Promise.resolve([]) : productList('/library/collections'),
        row.author_id
          ? client.read('/authors/' + row.author_id + '?publications=0').catch(cause => {
              // Author details are optional on a role card. Their outage
              // must not discard the successfully loaded like state.
              if (app.route.page !== 'cardDetail') throw cause;
              return { id: row.author_id, name: row.author_name || '' };
            })
          : Promise.resolve(undefined),
        app.route.page === 'cardDetail' ? Promise.resolve([]) : productList('/social/relations'),
      ]);
      if (!current()) return;
      interactions.value = state; comments.value = notes; library.value = saved; author.value = profile; relations.value = links;
      observePublicationLikes(likeTarget(routeId, interactions.value), current);
      void productRequest('/library/history', 'POST', { publication_id: routeId }).catch(() => {});
    } else {
      const work = client.works.get(routeId);
      if (work) {
        const [rows, reviews] = await Promise.all([client.list('/publications'), productList('/creator/reviews')]);
        if (current())
          publication.value = rows.find((p) => p.source_work_id === work.id);
        if (current()) review.value = reviews.filter((r) => r.work_id === work.id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        if (current()) {
          visibility.value = savedPublicationVisibility(app.data.drafts, routeId)
            ?? (review.value?.status === 'pending' ? review.value.requested_visibility : undefined)
            ?? publication.value?.visibility ?? 'private';
          publicationLoaded.value = true;
        }
      }
    }
  } catch (e) {
    if (current()) {
      error.value = operationError(e);
      loadFailed.value = true;
    }
  } finally {
    if (current()) loading.value = false;
  }
}
watch(
  () => [
    app.route.page,
    app.route.id,
    app.route.tab,
    app.key,
    app.businessMode,
  ],
  loadContent,
  { immediate: true },
);
const role = computed(() =>
  app.route.page === 'cardDetail'
    ? isPublic.value
      ? shared.value
      : app.data.roles.find((item) => item.id === app.route.id)
    : undefined,
);
const story = computed(() =>
  app.route.page === 'novelDetail'
    ? isPublic.value
      ? shared.value
      : app.data.stories.find((item) => item.id === app.route.id)
    : undefined,
);
const content = computed(() => role.value || story.value);
const cast = computed(() =>
  app.data.roles.filter((item) => story.value?.castIds.includes(item.id)),
);
const authorView = computed(() => app.route.page === 'authorProfile');
const displayedAuthor = computed(() => author.value && !authorView.value && publicationAuthorName.value !== undefined
  ? { ...author.value, name: publicationAuthorName.value } : author.value);
const relatedSessions = computed(
  () =>
    app.data.sessions.filter((item) => item.contentId === content.value?.id)
      .length,
);
async function start() {
  if (
    !content.value ||
    app.busy ||
    starting.value ||
    publishing.value ||
    loading.value
  )
    return;
  const current = viewIsCurrent(),
    contentId = content.value.id,
    contentKind = role.value ? 'role' : 'story',
    publicCopy = isPublic.value;
  starting.value = true;
  error.value = '';
  chatUnavailable.value = false;
  try {
    let session;
    if (publicCopy) {
      session = await startPublicationSession(contentId, contentKind);
    } else session = await openSession(contentId, contentKind, false);
    if (current() && session)
      navigate({
        page: session.kind === 'role' ? 'chatRoom' : 'reader',
        id: session.id,
      });
  } catch (e) {
    if (current()) {
      chatUnavailable.value = isConversationUnavailable(e);
      error.value = chatUnavailable.value ? '这个角色暂时无法对话。' : operationError(e);
    }
  } finally {
    if (current()) starting.value = false;
  }
}
async function publish(withdraw = false) {
  const client = businessClient();
  if (
    !client ||
    !content.value ||
    publishing.value ||
    starting.value ||
    loading.value ||
    !publicationLoaded.value ||
    app.busy
  )
    return;
  const contentId = content.value.id,
    previous = publication.value,
    targetVisibility = withdraw ? 'private' : visibility.value;
  if (withdraw && !previous) return;
  const current = viewIsCurrent();
  publishing.value = true;
  error.value = '';
  try {
    app.data.drafts[publicationVisibilityKey(contentId)] = targetVisibility;
    await persist();
    if (!current()) return;
    if (!withdraw && targetVisibility !== 'private') {
      await client.preparePublication(contentId);
      if (!current()) return;
      await reloadBusinessData();
      if (!current()) return;
    }
    const work = client.work(contentId);
    let result;
    if (withdraw) {
      const response = await client.write(
        '/publications/' + previous.id,
        'DELETE',
        {
          revision: previous.revision,
        },
      );
      result = {
        ...previous,
        visibility: 'private',
        revision: response.revision,
      };
    } else
      result = previous
        ? await client.write('/publications/' + previous.id, 'PATCH', {
            revision: previous.revision,
            visibility: targetVisibility,
            refresh_content: targetVisibility !== 'private',
          })
        : await client.write('/publications', 'POST', {
            work_id: work.id,
            visibility: targetVisibility,
          });
    if (!current()) return;
    publication.value = result;
    if (targetVisibility === 'private') {
      visibility.value = 'private';
      if (review.value?.status === 'pending') review.value = { ...review.value, status: 'cancelled' };
    } else if (result.review_status) review.value = { status: result.review_status, requested_visibility: targetVisibility };
    notify(
      withdraw
        ? '公开副本已撤回，别人已复制的作品仍保留。'
        : targetVisibility === 'private' ? '作品仅自己可见，无需送审。'
          : result.review_status === 'pending'
            ? targetVisibility === 'unlisted' ? '作品已提交审核，通过后持有链接的人可访问。' : '作品已提交审核，通过后将在广场展示。'
            : targetVisibility === 'unlisted' ? '作品仅链接分享可见，不在广场展示。' : '作品已公开，聊天与记忆未分享。',
    );
  } catch (e) {
    if (current()) error.value = operationError(e);
  } finally {
    if (current()) publishing.value = false;
  }
}
async function submitReport() {
  if (!content.value || !reportText.value.trim() || reportBusy.value) return;
  reportBusy.value = true;
  try {
    await productRequest('/reports', 'POST', { target_type: 'publication', target_id: content.value.id, reason: reportText.value.trim() });
    reportOpen.value = false;
    reportText.value = '';
    notify('举报已提交，等待处理');
  } catch (e) { error.value = operationError(e); }
  finally { reportBusy.value = false; }
}
const queueLike = publicationLikes();
function likeTarget(id: string, state: any) {
  return { id,
    get liked() { return state.liked; }, set liked(v) { state.liked = v; },
    get likeCount() { return state.counts.likes; }, set likeCount(v) { state.counts.likes = v; },
    get ownLikeCount() { return state.own_count; }, set ownLikeCount(v) { state.own_count = v; },
    get heat() { return state.heat; }, set heat(v) { state.heat = v; },
  };
}
function like(cancel: boolean) {
  if (!content.value || !interactions.value || !isPublic.value) return;
  error.value = '';
  return queueLike(likeTarget(content.value.id, interactions.value), cancel, viewIsCurrent(), message => { error.value = message; });
}
async function interact(action: 'comment' | 'follow') {
  if (interacting.value) return;
  const current = viewIsCurrent();
  interacting.value = true; error.value = '';
  try {
    if (action === 'follow' && author.value) {
      const existing = relations.value.find((r) => r.kind === 'follow' && r.target_id === author.value.id);
      if (existing) await productRequest('/social/relations/' + existing.id, 'DELETE');
      else await productRequest('/social/relations', 'POST', { target_id: author.value.id, kind: 'follow' });
      if (!current()) return;
      const [profile, links] = await Promise.all([productRequest('/authors/' + author.value.id + (authorView.value ? '' : '?publications=0')), productList('/social/relations')]);
      if (current()) { author.value = profile; relations.value = links; }
    } else if (content.value && isPublic.value) {
      const path = '/catalog/works/' + content.value.id;
      await productRequest(path + '/comments', 'POST', { text: commentText.value.trim() });
      if (!current()) return;
      const [state, notes] = await Promise.all([productRequest(path + '/interaction'), productList(path + '/comments')]);
      if (current()) { interactions.value = state; comments.value = notes; if (action === 'comment') commentText.value = ''; }
    }
  } catch (e) { if (current()) error.value = operationError(e); }
  finally { if (current()) interacting.value = false; }
}
</script>

<template>
  <div class="content-view stack" :style="{ '--detail-clearance': detailClearance + 'px' }" :class="{ 'role-content-view': app.route.page === 'cardDetail' }">
    <header class="toolbar content-navigation">
      <BackButton @click="back" />
      <div v-if="app.route.page === 'cardDetail'" class="page-heading-copy">
        <span class="eyebrow page-ornament" lang="en" aria-hidden="true">CHARACTER CARD</span>
        <span class="detail-heading">角色卡详情</span>
      </div><span v-else class="eyebrow page-ornament page-heading-copy" lang="en" aria-hidden="true">{{
        authorView
          ? 'MY CREATIVE SPACE'
          : role
            ? 'CHARACTER CARD'
            : 'INTERACTIVE STORY'
      }}</span>
      <button v-if="role && isPublic" type="button" class="icon-button" aria-label="举报作品" title="举报作品" @click="reportOpen = true"><Flag :size="18" aria-hidden="true" /></button>
    </header>
    <div v-if="error" class="studio-alert status-banner" role="alert">
      <p>{{ error }}</p>
      <button v-if="chatUnavailable" class="button" @click="navigate('discover')">看看其他</button>
    </div>
    <button v-if="loadFailed" class="button quiet" @click="loadContent">
      重试加载
    </button>
    <template v-if="authorView">
      <section class="glass panel empty-state">
        <span class="studio-symbol"><UserRound :size="24" /></span>
        <img v-if="author?.avatar" :src="author.avatar" alt="作者头像" width="80" height="80" />
        <h1>{{ author?.name || (ownAuthor ? app.data.profile.name || '我的创作空间' : '创作者') }}</h1>
        <p class="muted">
          {{ author?.bio || (ownAuthor ? app.data.profile.bio : '') || '每个世界，都从一次动笔开始。' }}
        </p>
        <p class="muted">
          {{ author?.works ?? 0 }} 部公开作品 · {{ author?.followers ?? 0 }} 位关注者 · {{ author?.following ?? 0 }} 个关注
        </p>
        <button
          class="button primary"
          v-if="ownAuthor"
          @click="navigate({ page: 'myCreation' })"
        >
          <Feather :size="16" />管理我的创作
        </button>
        <div v-if="!ownAuthor && author" class="toolbar"><button class="button primary" :disabled="interacting" @click="interact('follow')">{{ author.followed ? '取消关注' : '关注作者' }}</button><button class="button quiet" @click="navigate({ page: 'authorBlock', id: author.id })">屏蔽与举报</button></div>
      </section>
      <div class="card-grid">
        <button
          v-for="item in author?.publications?.items || []"
          :key="item.id"
          class="glass studio-work-card"
          @click="navigate({ page: item.kind === 'character' ? 'cardDetail' : 'novelDetail', id: item.id, tab: 'public' })"
        >
          <span class="studio-work-image"
            ><img v-if="item.content?.cover" :src="item.content.cover" alt="" /><span v-else>{{
              item.name.slice(0, 1)
            }}</span></span
          ><span class="studio-work-body"
            ><strong>{{ item.name }}</strong
            ><span class="muted">{{ item.content?.introduction }}</span></span
          >
        </button>
      </div>
    </template>
    <RoleDetail v-else-if="role" @clearance="detailClearance = $event" :key="app.key + ':' + role.id" :role="role" :author="displayedAuthor" :public="isPublic" :counts="interactions?.counts" :liked="interactions?.liked" :starting="starting" :following="interacting" :busy="app.busy || publishing || loading" @start="start" @like="like" @follow="interact('follow')">
      <template v-if="!isPublic" #management>
        <details class="role-management studio-details">
          <summary>管理作品</summary>
          <p v-if="review" class="muted" role="status">发布状态：{{ ({ pending: '审核中', approved: '已发布', rejected: '未通过', cancelled: '草稿' } as Record<string,string>)[review.status] || review.status }}{{ review.reason ? ' · ' + review.reason : '' }}</p>
          <label v-if="app.businessMode" class="content-visibility">作品可见性
            <select v-model="visibility" :disabled="publishing || loading || !publicationLoaded"><option v-for="option in publicationVisibilityOptions" :key="option.value" :value="option.value">{{ option.label }}</option></select>
          </label>
          <div class="toolbar">
            <button class="button" :disabled="app.busy" @click="navigate(roleEditorTarget(role, app.data.drafts, false))">编辑</button>
            <button v-if="app.businessMode" class="button" :disabled="publishing || starting || app.busy || loading || !publicationLoaded" @click="publish()">{{ visibility === 'private' ? '保存为仅自己可见' : publication ? '更新并提交审核' : '提交审核' }}</button>
            <button v-if="app.businessMode && publication && (['public', 'unlisted'].includes(publication.visibility) || review?.status === 'pending')" class="button quiet" :disabled="publishing || starting || loading" @click="publish(true)">撤回发布</button>
          </div>
        </details>
      </template>
    </RoleDetail>
    <template v-else-if="content">
      <section class="glass panel content-hero">
        <div class="content-cover">
          <Artwork
            :src="content.cover"
            :image-id="content.imageId"
            :name="content.name"
          />
        </div>
        <div class="content-copy">
          <span class="content-kicker">{{
            isPublic
              ? '公开作品'
              : role
                ? '只属于你的角色'
                : story?.builtIn
                  ? '内置互动故事'
                  : '你的私人作品'
          }}</span>
          <h1>{{ content.name }}</h1>
          <button v-if="isPublic && author" class="quiet" @click="navigate({ page: 'authorProfile', id: author.id })">作者 · {{ displayedAuthor?.name || '创作者' }} <ChevronRight :size="15" /></button>
          <p>{{ content.subtitle }}</p>
          <div class="content-tags">
            <span v-for="tag in content.tags" :key="tag" class="badge">{{
              tag
            }}</span>
          </div>
          <p class="muted">{{ content.introduction }}</p>
          <small class="muted"
            >{{
              story?.chapters.length + ' 个章节'
            }}<template v-if="relatedSessions">
              · {{ relatedSessions }} 段已有会话</template
            ></small
          >
          <label v-if="app.businessMode && !isPublic && !story?.builtIn" class="content-visibility">
            作品可见性
            <select v-model="visibility" aria-label="作品可见性" :disabled="publishing || loading || !publicationLoaded">
              <option v-for="option in publicationVisibilityOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </label>
          <div class="content-actions detail-actions">
            <button
              class="button primary"
              :disabled="app.busy || publishing || starting || loading"
              @click="start"
            >
              <MessageCircle v-if="role" :size="17" /><BookOpen
                v-else
                :size="17"
              />{{ isPublic ? '复制并开始' : role ? '开始聊天' : '进入故事'
              }}<ArrowRight :size="16" /></button
            ><WorkCollectionButton :content-id="content.id" :public="isPublic" /><button
              v-if="!isPublic && (role || !story?.builtIn)"
              class="button quiet"
              :disabled="app.busy"
              @click="
                navigate(role ? roleEditorTarget(role, app.data.drafts, false) : { page: 'storyCreate', id: content.id })
              "
            >
              <Pencil :size="15" />编辑
            </button>
            <button
              v-if="app.businessMode && !isPublic && !story?.builtIn"
              class="button"
              :disabled="
                publishing ||
                starting ||
                app.busy ||
                loading ||
                !publicationLoaded
              "
              @click="publish()"
            >
              {{
                visibility === 'private' ? '保存为仅自己可见'
                  : publication ? '更新并提交审核' : '提交审核'
              }}
            </button>
            <button
              v-if="
                app.businessMode &&
                !isPublic &&
                publication && (['public', 'unlisted'].includes(publication.visibility) || review?.status === 'pending')
              "
              class="button quiet"
              :disabled="publishing || starting || loading"
              @click="publish(true)"
            >
              撤回发布
            </button>
          </div>
        </div>
      </section>
      <p v-if="review" class="glass panel muted" role="status">发布状态：{{ ({ pending: '审核中', approved: '已通过', rejected: '未通过', cancelled: '已撤回' } as Record<string,string>)[review.status] || review.status }}{{ review.reason ? ' · ' + review.reason : '' }}</p>
      <section v-if="isPublic && interactions" class="glass panel stack">
        <div class="toolbar"><PublicationLikeButton :count="interactions.counts.likes" :liked="interactions.liked" :name="content?.name" @like="like" /><span class="muted">{{ interactions.counts.collections }} 收藏 · {{ interactions.counts.comments }} 评论</span><button type="button" class="icon-button" aria-label="举报作品" title="举报作品" @click="reportOpen = true"><Flag :size="18" aria-hidden="true" /></button></div>
        <form v-validate class="stack" @submit.prevent="interact('comment')"><label class="field">留下评论<textarea v-model="commentText" required maxlength="2000" rows="3" placeholder="聊聊你的感受" /></label><button class="button" :disabled="interacting">发表评论</button></form>
        <article v-for="comment in comments" :key="comment.id" class="content-body"><button class="quiet" @click="navigate({ page: 'authorProfile', id: comment.account_id })">{{ comment.author_name || '读者' }}</button><p>{{ comment.text }}</p></article>
      </section>
      <section class="glass panel stack">
        <span class="eyebrow">THE BEGINNING</span>
        <h2>{{ role ? '初次相遇' : '故事开篇' }}</h2>
        <div class="content-body">{{ content.opening || '还没有填写开场白。' }}</div>
      </section>
      <template v-if="story"
        ><section v-if="cast.length" class="glass panel stack">
          <h2>故事里的人</h2>
          <div class="content-cast-grid">
            <button
              v-for="item in cast"
              :key="item.id"
              class="content-cast"
              @click="navigate({ page: 'cardDetail', id: item.id })"
            >
              <img v-if="item.cover" :src="item.cover" alt="" /><span v-else>{{
                item.name.slice(0, 1)
              }}</span
              ><strong>{{ item.name }}</strong
              ><ChevronRight :size="15" />
            </button>
          </div>
        </section>
        <section class="glass panel stack">
          <h2>章节目录</h2>
          <div v-if="story.chapters.length">
            <details
              v-for="(chapter, index) in story.chapters"
              :key="chapter.id"
              class="studio-details"
            >
              <summary class="content-chapter-row">
                <small>{{ String(index + 1).padStart(2, '0') }}</small
                ><strong>{{ chapter.title }}</strong
                ><ChevronRight :size="15" />
              </summary>
              <p class="content-body">
                {{ chapter.text || '章节正文将在故事中展开。' }}
              </p>
            </details>
          </div>
          <p v-else class="muted">故事从一次选择开始，目前尚无固定章节。</p>
        </section></template
      >
    </template>
    <section
      v-else-if="loading"
      class="glass panel empty-state"
      role="status"
      aria-live="polite"
    >
      正在加载作品…
    </section>
    <section v-else-if="!loadFailed" class="glass panel empty-state">
      <BookOpen :size="32" />
      <h2>这段故事暂时不在这里</h2>
      <p class="muted">它可能已被删除，或当前账号没有访问权限。</p>
      <button class="button quiet" @click="navigate({ page: 'discover' })">
        返回发现<ArrowRight :size="16" />
      </button>
    </section>
    <Teleport to="body"><div v-if="reportOpen" class="modal-scrim" @click.self="reportOpen = false" @keydown.esc="reportOpen = false"><form v-validate class="dialog glass stack" role="dialog" aria-modal="true" aria-label="举报作品" @submit.prevent="submitReport"><div class="toolbar"><h2>举报作品</h2><button type="button" class="quiet" @click="reportOpen = false">关闭</button></div><label class="field"><span>举报原因 <span aria-hidden="true">*</span></span><textarea v-model="reportText" required rows="4" maxlength="1000" placeholder="请描述需要处理的内容" /></label><button type="submit" class="button primary" :disabled="reportBusy">{{ reportBusy ? '提交中…' : '提交举报' }}</button></form></div></Teleport>
  </div>
</template>

<style scoped>
.content-visibility { display: grid; gap: 8px; margin: 18px 0; font-size: var(--text-13); }
.content-visibility select { max-width: 100%; padding: 10px; border: 1px solid var(--line); border-radius: 11px; background: var(--paper); color: var(--ink); }
.detail-heading { flex: 1; min-width: 0; font-size: var(--text-17); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.role-management { margin-top: 13px; }
.role-management .content-visibility select { border-radius: 13px; }
.role-content-view { max-width: 706px; padding-bottom: var(--detail-clearance, 0px); }
.content-navigation { gap: 4px; min-height: 44px; }
.content-navigation > .icon-button:last-child { margin-left: auto; }
.role-content-view .detail-heading { color: var(--ink); }
</style>
