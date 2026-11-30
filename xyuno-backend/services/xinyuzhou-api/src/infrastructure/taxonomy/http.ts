import type { TaxonomyTerm } from '../../business/ports/taxonomy.js';
import type { CasePeer } from '../case-delivery/http.js';
import { BusinessError } from '../../business/rules.js';

/** Uses the configured Client → Business communication node and its per-API authorization. */
export function taxonomyReader(peer?: CasePeer, snapshot = false) {
    if (peer) {
        const url = new URL(peer.origin);
        if (Buffer.byteLength(peer.token) < 32 || (url.protocol !== 'https:' &&
            !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
            throw Error('Taxonomy communication requires credentials and HTTPS or loopback');
    }
    return async (query: URLSearchParams): Promise<unknown> => {
        if (!peer) throw new BusinessError('unavailable', 'taxonomy_unavailable', '尚未配置词库通信服务。');
        const url = new URL(snapshot ? '/internal/v1/taxonomy/snapshot' : '/internal/v1/taxonomy', peer.origin);
        url.search = query.toString();
        let response: Response;
        try {
            response = await fetch(url, { redirect: 'error', headers: { Authorization: 'Bearer ' + peer.token }, signal: AbortSignal.timeout(peer.timeoutMs ?? 5000) });
        } catch {
            throw new BusinessError('unavailable', 'taxonomy_unavailable', '词库服务暂不可用。');
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw new BusinessError('unavailable', 'taxonomy_unavailable', '词库通信未获授权或服务暂不可用。');
        }
        const body = await response.json() as { code?: string; data?: { items?: unknown[] } };
        if (body.code !== 'ok' || !Array.isArray(body.data?.items))
            throw new BusinessError('upstream', 'taxonomy_invalid_response', '词库服务响应无效。');
        return body.data;
    };
}

/** Internal resolver only: never expose this full snapshot through the user options endpoint. */
export function taxonomySnapshotReader(peer?: CasePeer) {
    const read = taxonomyReader(peer, true);
    return async (): Promise<TaxonomyTerm[]> => (await read(new URLSearchParams()) as { items: TaxonomyTerm[] }).items;
}
