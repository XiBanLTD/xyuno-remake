<script setup lang="ts">
import {formatWalletAmount,walletAmountSchema} from '../services/commerce-contract';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CreditCard, ReceiptText, Zap } from '@lucide/vue';
import { app, back, navigate, replaceRoute } from '../../../../packages/web-shared/src/store';
import { routeAvailable } from '../../../../packages/web-shared/src/v1023';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
import BackButton from '../../../../packages/web-shared/src/components/BackButton.vue';
import MembershipCenter from './MembershipCenter.vue';
import PointsPurchase from './PointsPurchase.vue';
import '../styles/commerce.css';

const props = defineProps<{ historyOnly?: boolean }>();
const membership = computed(() => app.route.tab === 'membership');
const purchase = ref<InstanceType<typeof PointsPurchase>>();
function openRecords() {
  purchase.value?.rememberSelection();
  navigate('chargingOrders');
}
const chargeCatalogAvailable = computed(() => routeAvailable('points', app.capabilities));
function selectMembership(show: boolean) {
  if (show !== membership.value) replaceRoute({ page: 'charging', tab: show ? 'membership' : undefined });
}
const balance = ref<string>();
const settlementVersion = ref(0);
function foreground(){if(!document.hidden)settlementVersion.value++;}
function restored(event:PageTransitionEvent){if(event.persisted)foreground();}
onMounted(()=>{document.addEventListener('visibilitychange',foreground);window.addEventListener('pageshow',restored);});
onBeforeUnmount(()=>{document.removeEventListener('visibilitychange',foreground);window.removeEventListener('pageshow',restored);});
watch(() => app.key, () => { balance.value = undefined; });
watch(() => [
  (membership.value || !chargeCatalogAvailable.value) && !props.historyOnly && app.authenticated && app.businessMode,
  app.key, settlementVersion.value,
] as const,
  async ([visible, account], _previous, cleanup) => {
    if (!visible || !account) return;
    let active = true;
    cleanup(() => { active = false; });
    try {
      const wallet = await productRequest('/wallet/sources');
      if (active && account === app.key && typeof wallet.available === 'string' && walletAmountSchema.safeParse(wallet.available).success)
        balance.value = formatWalletAmount(wallet.available);
    } catch {
      // Catalog navigation stays available when the balance fails to load.
    }
  }, { immediate: true });
</script>

<template>
  <header v-if="!historyOnly" class="page-heading charging-heading">
    <BackButton @click="back()" />
    <div class="page-heading-copy">
      <span class="eyebrow page-ornament" lang="en" aria-hidden="true">TOP UP</span>
      <h1>充电中心</h1>
    </div>
    <div v-if="app.authenticated && app.businessMode" class="toolbar charging-actions">
      <span v-if="balance !== undefined" class="commerce-pill" aria-label="可用电量"><Zap :size="16" /> {{ balance }}</span>
      <button type="button" class="button quiet" @click="openRecords"><ReceiptText :size="16" /> 记录</button>
    </div>
  </header>
  <button v-if="!app.authenticated" class="button" @click="app.authOpen = true">登录后查看{{ historyOnly ? '充电记录' : '充电中心' }}</button>
  <p v-else-if="!app.businessMode" class="muted">连接账户后使用充电中心。</p>
  <template v-else-if="historyOnly">
    <PointsPurchase mode="history" />
  </template>
  <template v-else>
    <nav class="segmented commerce-segments" aria-label="充电中心分段">
      <button type="button" :class="{ selected: !membership }" :aria-pressed="!membership" @click="selectMembership(false)"><Zap :size="16" /> 充电</button>
      <button type="button" :class="{ selected: membership }" :aria-pressed="membership" @click="selectMembership(true)"><CreditCard :size="16" /> 月卡</button>
    </nav>
    <template v-if="membership">
      <MembershipCenter v-if="routeAvailable('membership', app.capabilities)" :return-order="app.route.id" in-charging @settled="settlementVersion++" />
      <p v-else class="glass commerce-card">当前没有可售月卡。</p>
    </template>
    <template v-else>
      <PointsPurchase v-if="chargeCatalogAvailable" ref="purchase" mode="catalog" @balance="balance = $event" />
      <div v-else class="glass commerce-card stack">
        <p>当前没有可用的充值渠道。可在记录中查询原订单。</p>
        <button type="button" class="button quiet" @click="navigate('support')">联系我们</button>
      </div>
    </template>
  </template>
</template>
