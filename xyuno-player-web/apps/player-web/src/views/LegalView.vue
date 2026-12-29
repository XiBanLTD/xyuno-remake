<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ArrowLeft, RefreshCw } from '@lucide/vue';
import { app, back, navigate } from '../../../../packages/web-shared/src/store';
import { playerFetch } from '../../../../packages/web-shared/src/services/player-platform';
import { appPath } from '../../../../packages/web-shared/src/paths';
import '../styles/legal.css';

type LegalBlock =
  | { kind?: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] };
type LegalDocument = { id: string; title: string; blocks: LegalBlock[] };

const loading = ref(true);
const error = ref('');
const version = ref('');
const documents = ref<LegalDocument[]>([]);
const kind = computed(() => app.route.page === 'privacy' ? 'privacy' : 'terms');
const document = computed(() => documents.value.find(item => item.id === kind.value));
const title = computed(() => document.value?.title || (kind.value === 'privacy' ? '隐私政策' : '用户协议'));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const response = await playerFetch(appPath('/app2-api/legal'), {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('unavailable');
    const data = await response.json();
    if (typeof data.version !== 'string' || !Array.isArray(data.documents)) throw new Error('invalid');
    const next = data.documents.filter((item: any) => item && typeof item.id === 'string' &&
      typeof item.title === 'string' && Array.isArray(item.blocks)) as LegalDocument[];
    if (!next.some(item => item.id === kind.value)) throw new Error('missing');
    version.value = data.version;
    documents.value = next;
  } catch {
    error.value = '协议暂时无法加载，请检查网络后重试。';
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <section class="legal-page" aria-labelledby="legal-page-title">
    <header class="legal-page-header">
      <button type="button" class="icon-button legal-back" aria-label="返回" @click="back()">
        <ArrowLeft :size="21" :stroke-width="1.6" aria-hidden="true" />
      </button>
      <div>
        <span class="eyebrow">芯宇宙 · 内测文件</span>
        <h1 id="legal-page-title">{{ title }}</h1>
        <p>请以本页面展示的当前版本为准。注册时需要同时阅读并同意两份文件。</p>
      </div>
    </header>

    <nav class="legal-switcher" aria-label="协议切换">
      <button type="button" :class="{ active: kind === 'terms' }" @click="navigate('terms')">用户协议</button>
      <button type="button" :class="{ active: kind === 'privacy' }" @click="navigate('privacy')">隐私政策</button>
    </nav>

    <div class="legal-page-meta">当前版本：{{ version || '读取中…' }}</div>

    <div v-if="loading" class="legal-state" role="status" aria-busy="true">正在读取协议正文…</div>
    <div v-else-if="error" class="legal-state legal-error" role="alert">
      <p>{{ error }}</p>
      <button type="button" class="button primary" @click="load"><RefreshCw :size="16" aria-hidden="true" />重新加载</button>
    </div>
    <article v-else-if="document" class="legal-document">
      <template v-for="(block, index) in document.blocks" :key="index">
        <p v-if="block.kind !== 'table'" class="legal-paragraph">{{ block.text }}</p>
        <table v-else class="legal-table">
          <tbody>
            <tr v-for="(row, rowIndex) in block.rows" :key="rowIndex">
              <td v-for="(cell, cellIndex) in row" :key="cellIndex">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </article>

    <footer class="legal-page-footer">
      <button type="button" class="button quiet" @click="navigate('login')">返回登录</button>
      <button type="button" class="button quiet" @click="navigate(kind === 'terms' ? 'privacy' : 'terms')">阅读另一份文件</button>
    </footer>
  </section>
</template>
