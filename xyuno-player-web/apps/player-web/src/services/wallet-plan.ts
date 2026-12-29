import { ref, watch } from 'vue';
import { app } from '../../../../packages/web-shared/src/store';
import { productRequest } from '../../../../packages/web-shared/src/services/product';
/**
 * Whether the operator has published billing for this account's tenant. Before that the wallet is the single sandbox balance
 * and the check-in is the sandbox one; afterwards the four balances and the daily plan replace them.
 */
export type WalletPlan = { billing: boolean; daily: boolean };
export const walletPlan = ref<WalletPlan>();
let read = 0, loadedFor = '';
async function load(owner: string) {
  const request = ++read;
  walletPlan.value = undefined;
  if (!app.authenticated || !app.businessMode) return;
  try {
    const sources = await productRequest('/wallet/sources');
    if (request === read && owner === app.key) walletPlan.value = { billing: sources.billing_active === true, daily: sources.daily_plan === true };
  } catch { loadedFor = ''; /* The sandbox views stay in use; the next visit reads again. */ }
}
/** Reads the plan once per account, when a page that needs it opens. */
export function ensureWalletPlan() {
  if (!app.authenticated || !app.businessMode || loadedFor === app.key) return;
  loadedFor = app.key;
  void load(app.key);
}
watch(() => app.key, () => { loadedFor = ''; ++read; walletPlan.value = undefined; });
