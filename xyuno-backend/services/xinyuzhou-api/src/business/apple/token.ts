/**
 * The StoreKit `appAccountToken` is the order number reshaped as a UUID, so a transaction that was never finished can be
 * traced back to its order without a lookup.
 */
const orderPattern = /^order_([0-9a-f]{32})$/;
const tokenPattern = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/;
export function orderToken(orderId: unknown): string | undefined {
    const hex = typeof orderId === 'string' ? orderPattern.exec(orderId)?.[1] : undefined;
    return hex && `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function orderFromToken(uuid: unknown): string | undefined {
    const parts = typeof uuid === 'string' ? tokenPattern.exec(uuid.toLowerCase()) : null;
    return parts ? 'order_' + parts.slice(1).join('') : undefined;
}
