import type {ModelPeer} from '../../business/ports/model-sync.js';

export function modelPeer(origin: string, token: string): ModelPeer {
    const url = new URL(origin);
    if ((origin !== url.origin && origin !== url.origin + '/')
        || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
        || typeof token !== 'string' || !/^[!-~]{32,512}$/.test(token)) {
        throw Error('Invalid model sync peer');
    }
    async function request(action: string, body?: object) {
        const res = await fetch(url.origin + '/internal/v1/model-distribution/' + action, {
            method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: {authorization: 'Bearer ' + token, ...(body ? {'content-type': 'application/json'} : {})},
            body: body ? JSON.stringify(body) : undefined
        });
        if (!res.ok) {
            await res.body?.cancel();
            throw Error('Model sync HTTP failure');
        }
        return res.json();
    }
    return {
        failure: ({event_id, sequence, digest}, code) => request('failure', {event_id, sequence, digest, code}),
        latest: () => request('latest'),
        snapshot: event => request('snapshot/' + event.event_id),
        acknowledge: ({event_id, sequence, digest}) => request('ack', {event_id, sequence, digest})
    };
}
