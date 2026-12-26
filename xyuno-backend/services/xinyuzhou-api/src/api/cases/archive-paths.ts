// Client request paths that case archiving cares about. Matched against url.pathname as received (not decoded).
// User writes under these prefixes run inside the case archive request wrapper.
export const archivedUserWritePath = /^(?:\/api\/v1\/(?:publications|works|creator|reports|support\/tickets|growth\/activities|commerce\/withdrawals|account\/deactivation))(?:\/|$)/;
// Responses on these paths record which publications and generated results the user was shown.
export const publicationViewPath = /^\/api\/v1\/catalog\/works\/[^/]+\/view\/?$/;
export const generatedResultsPath = /^\/api\/v1\/me\/generated-results\/?$/;
