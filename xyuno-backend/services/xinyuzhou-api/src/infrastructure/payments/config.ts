import type { ChannelName, PaymentChannel } from '../../business/payments/channel.js';
import { createAlipay, loadAlipayMerchant } from './alipay.js';
import { createWechat, loadWechatMerchant, type Transport } from './wechat.js';
export interface PaymentSetup {
    channels: PaymentChannel[];
    /** Notifications are accepted and recovery runs. */
    processing: boolean;
    /** New orders may be created, per channel. Implies `processing`. */
    newOrders: ReadonlySet<ChannelName>;
}
/**
 * Merchant configuration comes from the environment and from the files it names, nowhere else. Without a file the
 * channel does not exist: no adapter is built and no request can be made.
 */
export function paymentSetup(env: Readonly<Record<string, string | undefined>>, transport?: Transport): PaymentSetup {
    const channels: PaymentChannel[] = [], open = new Set<ChannelName>();
    const processing = env.PAYMENT_PROCESSING === '1', wanted = processing && env.PAYMENT_NEW_ORDERS === '1';
    const wechat = loadWechatMerchant(env.PAYMENT_WECHAT_CONFIG_FILE);
    if (wechat) { channels.push(createWechat(wechat, { transport })); if (wanted) open.add('wechat'); }
    const alipay = loadAlipayMerchant(env.PAYMENT_ALIPAY_CONFIG_FILE);
    if (alipay) { channels.push(createAlipay(alipay, { transport })); if (wanted && alipay.desktopPage) open.add('alipay'); }
    return { channels, processing: processing && channels.length > 0, newOrders: open };
}
