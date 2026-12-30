const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
/** A player takes the reward of a system notice (batch 4). Sending and approving notices is an operator's job, in the admin API. */
export const noticeRoutes = [
    route('POST', /^\/commerce\/notices\/claim$/, 'claimNotice'),
];
