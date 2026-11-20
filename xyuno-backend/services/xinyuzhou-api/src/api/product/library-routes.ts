const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
export const libraryRoutes = [
    route('GET|POST', /^\/library\/albums$/, 'albums'),
    route('PATCH|DELETE', /^\/library\/albums\/([^/]+)$/, 'albumUpdate'),
    route('GET|POST', /^\/library\/collections$/, 'collections'),
    route('PATCH|DELETE', /^\/library\/collections\/([^/]+)$/, 'collectionUpdate'),
    route('GET|POST', /^\/library\/history$/, 'history'),
    route('GET', /^\/library\/likes$/, 'likedWorks'),
    route('GET', /^\/catalog\/works$/, 'catalogWorks'),
    route('GET', /^\/catalog\/tags$/, 'catalogTags'),
    route('GET', /^\/catalog\/works\/status$/, 'catalogStatus'),
    route('GET', /^\/catalog\/works\/([^/]+)\/view$/, 'workView'),
    route('GET', /^\/catalog\/works\/([^/]+)\/interaction$/, 'workInteraction'),
    route('POST', /^\/catalog\/works\/([^/]+)\/like$/, 'workLike'),
    route('GET|POST', /^\/catalog\/works\/([^/]+)\/comments$/, 'workComments'),
    route('GET', /^\/authors\/([^/]+)$/, 'author'),
];
