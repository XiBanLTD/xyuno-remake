const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
/** The player's own badges: read what is held, wear up to three (batch 4). Operators manage badges through the admin API. */
export const badgeRoutes = [
    route('GET|POST', /^\/badges$/, 'userBadges'),
];
