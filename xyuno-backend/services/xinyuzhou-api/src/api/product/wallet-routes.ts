const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
/** Wallet views, the daily check-in and turn orders (batch 2). Payment entries under /points stay with batch 3. */
export const walletRoutes = [
    route('GET', /^\/wallet\/sources$/, 'walletSources'),
    route('GET', /^\/wallet\/entries$/, 'walletEntries'),
    route('GET', /^\/wallet\/profile$/, 'walletProfile'),
    route('GET', /^\/points\/timed-rewards$/, 'timedRewards'),
    route('GET', /^\/points\/daily-tasks$/, 'dailyTasks'),
    route('GET|POST', /^\/points\/membership-daily-claims$/, 'membershipDailyClaims'),
    route('GET', /^\/points\/checkin-cards$/, 'checkinCards'),
    route('GET', /^\/points\/order-history$/, 'orderHistory'),
    route('GET', /^\/points\/first-recharge-record$/, 'firstRecharge'),
    route('GET|POST', /^\/growth\/checkin$/, 'growthCheckin'),
    route('GET', /^\/chat-turns\/quotes$/, 'chatQuotes'),
    route('GET', /^\/chat-turns\/([^/]+)$/, 'chatTurn'),
    route('GET', /^\/chat-turn-cards$/, 'chatTurnCards'),
    route('GET', /^\/chat-turn-cards\/([^/]+)\/uses$/, 'chatTurnCardUses'),
];
