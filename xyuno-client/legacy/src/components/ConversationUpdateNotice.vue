<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Session } from '../types';
import { app, businessClient, newSession } from '../store';
const props = defineProps<{ session: Session; visible: boolean }>();
const fingerprint = ref(''), busy = ref(false), error = ref('');
const shown = computed(() => !!fingerprint.value && !props.session.appearance?.update_notice?.disabled && props.session.appearance?.update_notice?.dismissed !== fingerprint.value);
watch(() => [props.session.id, props.visible, app.key, app.connecting], async (_, __, cleanup) => {
  fingerprint.value = ''; error.value = '';
  const client = businessClient(), session = props.session, owner = app.key;
  if (!client || !props.visible || app.connecting || session.kind !== 'role' || session.appearance?.update_notice?.disabled) return;
  const controller = new AbortController(); cleanup(() => controller.abort());
  try {
    const result = await client.read(`/conversations/${client.conversation(session).id}/work-preview`, controller.signal);
    const preview = result.source_update || result;
    if (!controller.signal.aborted && owner === app.key && props.session === session && preview.available && preview.changed)
      fingerprint.value = preview.fingerprint;
  } catch { /* Failed update lookup never prevents reading the saved conversation. */ }
}, { immediate: true });
async function act(action: 'no' | 'yes' | 'never') {
  if (busy.value) return;
  busy.value = true; error.value = '';
  const client = businessClient(), session = props.session, owner = app.key;
  try {
    if (!client) return;
    if (action === 'yes') { await newSession(session.contentId, session.kind); return; }
    const result = await client.write(`/conversations/${client.conversation(session).id}/appearance`, 'PATCH', {
      revision: session.appearanceRevision || 0,
      update_notice: { disabled: action === 'never', dismissed: fingerprint.value },
    });
    if (owner === app.key && props.session === session) {
      session.appearance = result.appearance; session.appearanceRevision = result.appearance_revision;
    }
  } catch (e) {
    if (owner === app.key && props.session === session) {
      error.value = (e as Error).message || '操作未完成，请重试。';
      // Refresh only the independent appearance revision after another tab's change.
      try { const row = await client?.read('/conversations/' + client.conversation(session).id); if (row && owner === app.key && props.session === session) { session.appearance = row.appearance; session.appearanceRevision = row.appearance_revision; } } catch {}
    }
  } finally { busy.value = false; }
}
</script>
<template>
  <section v-if="shown" class="conversation-update-notice" aria-label="角色内容更新">
    <p>该内容已更新，是否开启新的会话。</p>
    <div class="update-actions">
      <button class="update-never" :disabled="busy" @click="act('never')">不再提示</button>
      <button :disabled="busy" @click="act('no')">否</button>
      <button class="update-yes" :disabled="busy || app.busy" @click="act('yes')">是</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
