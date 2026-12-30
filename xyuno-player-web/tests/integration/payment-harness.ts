// 批 3 支付 × 真实本地 v1 Client：Client 在"商户已开放"的模式下启动，微信与支付宝由离线平台桩应答（密钥在本次运行里临时生成，
// 商户配置只写进临时目录），除本机之外的任何主机都被拒绝，所以没有任何请求会离开本进程。
import { cleanups } from '../cleanup';
import { wechatPlatform, alipayPlatform } from '../../../xyuno-backend/services/xinyuzhou-api/tests/helpers/payment-fixtures.mjs';
import { startClient } from './client-harness';
const keys = ['PAYMENT_WECHAT_CONFIG_FILE', 'PAYMENT_ALIPAY_CONFIG_FILE', 'PAYMENT_PROCESSING', 'PAYMENT_NEW_ORDERS'];
export const P = 1_000_000;
export async function startPaymentClient(name: string, fixtureOptions: Record<string, unknown> = {}) {
  const context = { after: (stop: () => unknown) => { cleanups.push(stop); } };
  const wx = wechatPlatform(context), ali = alipayPlatform(context);
  const refused: string[] = [];
  const outside = globalThis.fetch;
  // 通道在建立时取走此刻的全局 fetch：先换成只认两个平台与本机的守卫，建好后再还原。
  const guard = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.mch.weixin.qq.com')) return wx.transport(url, init as RequestInit);
    if (url.startsWith('https://openapi.alipay.com')) return ali.transport(url, init as RequestInit);
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url) || url.startsWith('/')) return outside(input as string, init);
    refused.push(url);
    return Promise.reject(new Error('no external network in tests'));
  }) as typeof fetch;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { PAYMENT_WECHAT_CONFIG_FILE: wx.dir + '/wechat.json', PAYMENT_ALIPAY_CONFIG_FILE: ali.dir + '/alipay.json', PAYMENT_PROCESSING: '1', PAYMENT_NEW_ORDERS: '1' });
  globalThis.fetch = guard;
  let client: Awaited<ReturnType<typeof startClient>>;
  try { client = await startClient(name, fixtureOptions); }
  finally {
    globalThis.fetch = outside;
    for (const key of keys) saved[key] === undefined ? delete process.env[key] : (process.env[key] = saved[key]);
  }
  const post = (path: string, headers: Record<string, string>, body: BodyInit) => fetch(client.fixture.base + path, { method: 'POST', headers, body });
  return {
    ...client, wx, ali, refused,
    /** 渠道向商户回调：微信的签名加密通知。 */
    wechatNotify: (notice: ReturnType<typeof wx.notification>) => post('/api/v1/payments/wechat/notify', { 'Content-Type': notice.contentType, ...notice.headers }, notice.raw),
    /** 渠道向商户回调：支付宝的签名表单。 */
    alipayNotify: (notice: ReturnType<typeof ali.notification>) => post('/api/v1/payments/alipay/notify', { 'Content-Type': notice.contentType }, notice.raw),
    /** 运营发布商品（走 Business 的真实发布接口）。 */
    offers: (items: unknown[]) => client.admin('POST', 'payment-offers', { items }),
  };
}
export type PaymentClient = Awaited<ReturnType<typeof startPaymentClient>>;
/** 商品发布的一行：售价按分，赠电按点。 */
export const offer = (sku: string, extra: Record<string, unknown> = {}) => ({
  sku, expected_revision: 0, kind: 'credits', name: sku, amount_minor: 600, base_points: 6, first_bonus_points: 2, regular_bonus_points: 1, days: null,
  channels: ['wechat', 'alipay'], enabled: true, ...extra,
});
