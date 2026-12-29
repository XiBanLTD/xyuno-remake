export function isChatPath(path) {
  return path.startsWith('/admin/v1/prompt-test/') ||
    /^\/api\/v1\/(?:local-chat|conversations|tasks|requests|profile|assist|shares|ws)(?:\/|$)/.test(path) ||
    path === '/api/v1/support/assistant' || path === '/v1/chat/completions';
}
