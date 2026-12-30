const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
export const operationRoutes = [
    route('GET|POST', /^\/creator\/applications$/, 'creatorApplications'),
    route('GET|POST', /^\/creator\/reviews$/, 'creatorReviews'),
    route('GET|POST', /^\/reports$/, 'reports'),
    route('GET|POST', /^\/support\/tickets$/, 'tickets'),
    route('GET|PATCH', /^\/support\/tickets\/([^/]+)$/, 'ticketDetail'),
    route('POST', /^\/support\/tickets\/([^/]+)\/messages$/, 'ticketReply'),
    route('GET', /^\/support\/attachments\/([^/]+)$/, 'supportAttachment'),
    route('POST', /^\/account\/deactivation$/, 'deactivate'),
];
