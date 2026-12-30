const route = (methods: string, pattern: RegExp, method: string) => ({ methods: methods.split('|'), pattern, method });
/** A creator's own center and the analysis of one of their works (batch 5). Read only; the creator's applications are in the operation routes. */
export const creatorRoutes = [
    route('GET', /^\/creator\/center$/, 'creatorCenter'),
    route('GET', /^\/creator\/works\/([^/]+)\/analysis$/, 'workAnalysis'),
];
