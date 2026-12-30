const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
/** Real-payment catalog, orders and their reads (batch 3). Checkout and sync talk to a channel and are routed apart (`paymentAction`). */
export const paymentRoutes = [
    route('GET', /^\/points\/packs$/, 'paymentPacks'),
    route('GET', /^\/points\/memberships$/, 'paymentMemberships'),
    route('GET|POST', /^\/points\/orders$/, 'paymentOrders'),
    route('GET|POST', /^\/points\/membership-orders$/, 'paymentMembershipOrders'),
    route('GET', /^\/points\/(?:orders|membership-orders)\/([^/]+)$/, 'paymentOrder'),
];
/** The StoreKit transaction of an App Store order; like checkout and sync it cannot run inside the product dispatch's one transaction. */
export const appleReceiptPath = /^\/points\/apple-receipts\/([^/]+)$/;
export const paymentActionPath = /^\/points\/(?:orders|membership-orders)\/([^/]+)\/(checkout|sync)$/;
