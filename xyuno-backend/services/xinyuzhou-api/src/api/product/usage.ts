export function featureForPath(path: string, method = 'GET') {
    if (/^\/conversations\/[^/]+\/state(?:$|\/)/.test(path))
        return 'session_progress';
    if (/^\/conversations\/[^/]+\/memories(?:$|\/)/.test(path))
        return 'session_memory';
    if (/^\/conversations\/[^/]+\/saves(?:$|\/)/.test(path))
        return 'session_save';
    if (/^\/(?:personas|masks)(?:$|\/)/.test(path))
        return 'identity_mask';
    if (/^\/voices\/[^/]+\/preview$/.test(path) || path === '/voices/tts')
        return 'speaker_click';
    if (/^\/conversations\/[^/]+\/turns$/.test(path))
        return 'conversation_turn';
    if (/^\/conversations\/[^/]+\/candidates/.test(path) || /\/regenerate$/.test(path))
        return 'regenerate';
    if (/^\/conversations\/[^/]+\/appearance$/.test(path))
        return 'background_setting';
    if (/^\/conversations\/[^/]+\/inner-os$/.test(path))
        return 'inner_os';
    if (/^\/catalog\/works\/[^/]+\/view$/.test(path))
        return 'work_view';
    if (/^\/catalog\/works\/[^/]+\/like$/.test(path))
        return 'work_like';
    if (/^\/library\/collections/.test(path))
        return 'work_collection';
    if (/^\/library\/history$/.test(path) && method === 'POST')
        return 'work_view';
    if (/^\/catalog\/works\/[^/]+\/share$/.test(path) || /^\/conversations\/[^/]+\/shares$/.test(path))
        return 'work_share';
    return null;
}
export function usageSource(path: string) {
    if (path.startsWith('/conversations') || path.startsWith('/voices'))
        return 'conversation';
    if (path.startsWith('/catalog'))
        return 'discovery';
    if (path.startsWith('/works') || path.startsWith('/personas'))
        return 'studio';
    if (path.startsWith('/library'))
        return 'library';
    if (path.startsWith('/profile') || path.startsWith('/masks'))
        return 'profile';
    return 'unknown';
}
