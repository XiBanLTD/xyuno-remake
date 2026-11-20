import type { PoolClient } from 'pg';

const clients = new WeakMap<PoolClient, PoolClient>();
function queryTimeout(client: PoolClient, config: unknown): number | undefined {
    const override = typeof config === 'object' && config !== null && 'query_timeout' in config ? config.query_timeout : undefined;
    // Use pg's already resolved value (including connection-string options), not
    // an independently parsed/defaulted configuration.
    const parameters = 'connectionParameters' in client ? client.connectionParameters : undefined;
    const fallback = typeof parameters === 'object' && parameters !== null && 'query_timeout' in parameters ? parameters.query_timeout : undefined;
    const value = override || fallback;
    return value ? Math.max(1, Number(value)) : undefined;
}

/** Keep pg's historical FIFO on one physical connection outside its deprecated queue.
 * Transaction commands and all repositories share this queue; other clients do not.
 */
export function serialClient(client: PoolClient): PoolClient {
    const existing = clients.get(client);
    if (existing) return existing;
    let tail = Promise.resolve();
    const query = (...args: unknown[]) => {
        const config = args[0];
        const submittable = typeof config === 'object' && config !== null && 'submit' in config && typeof config.submit === 'function';
        const callbackIndex = submittable && typeof args[1] === 'function' ? 1 : typeof args[2] === 'function' ? 2 : typeof args[1] === 'function' ? 1 : -1;
        const configCallback = typeof config === 'object' && config !== null && 'callback' in config && typeof config.callback === 'function' ? config.callback : undefined;
        const callback = submittable && configCallback ? configCallback : callbackIndex >= 0 ? args[callbackIndex] : configCallback;
        // pg attaches a supplied callback to a Query object at submission, even
        // when that object will wait in the queue and expire before dispatch.
        if (submittable && !configCallback && typeof callback === 'function') Reflect.set(config, 'callback', callback);
        let resolve!: (value: unknown) => void;
        let reject!: (error: unknown) => void;
        const result = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
        // Callback/submittable users do not receive this private result promise.
        if (callback || submittable) void result.catch(() => {});
        const timeout = queryTimeout(client, config);
        const deadline = timeout === undefined ? undefined : performance.now() + timeout;
        let expired = false;
        const expire = () => {
            if (expired) return;
            expired = true;
            const error = new Error('Query read timeout');
            reject(error);
            if (submittable && typeof config === 'object' && config !== null && 'handleError' in config && typeof config.handleError === 'function') {
                Reflect.apply(config.handleError, config, [error, Reflect.get(client, 'connection')]);
            } else if (typeof callback === 'function') Reflect.apply(callback, undefined, [error]);
        };
        // Like pg, a timeout starts at submission, including time spent queued.
        const queuedTimer = timeout === undefined ? undefined : setTimeout(expire, timeout);
        const previous = tail;
        tail = new Promise<void>(release => {
            void previous.then(() => {
                clearTimeout(queuedTimer);
                const remaining = deadline === undefined ? undefined : deadline - performance.now();
                if (expired || (remaining !== undefined && remaining <= 0)) {
                    expire(); release(); return;
                }
                let finished = false;
                let settled = submittable;
                let drained = false;
                const finish = () => {
                    if (finished || !settled || !drained) return;
                    finished = true;
                    client.removeListener('drain', onDrain);
                    client.removeListener('error', onDisconnect);
                    client.removeListener('end', onDisconnect);
                    release();
                };
                const onDrain = () => { drained = true; finish(); };
                const onDisconnect = () => { drained = true; finish(); };
                const failure = (error: unknown) => {
                    settled = true; reject(error);
                    // SQL failures and read timeouts can precede ReadyForQuery.
                    // Wait for drain before submitting the next operation/ROLLBACK.
                    const problem = error instanceof Error ? error : undefined;
                    const code = problem && 'code' in problem ? String(problem.code) : '';
                    if (!(code.match(/^[0-9A-Z]{5}$/) && !code.startsWith('08') && !code.startsWith('57P')) && problem?.message !== 'Query read timeout') drained = true;
                    finish();
                };
                client.once('drain', onDrain);
                client.once('error', onDisconnect);
                client.once('end', onDisconnect);
                const submitted = [...args];
                if (remaining !== undefined && !submittable) {
                    submitted[0] = typeof config === 'string' ? { text: config, query_timeout: Math.max(1, remaining) }
                        : typeof config === 'object' && config !== null ? { ...config, query_timeout: Math.max(1, remaining) } : config;
                }
                if (typeof callback === 'function' && !submittable) {
                    const complete = function (this: unknown, error: unknown, value: unknown) {
                        if (error) failure(error); else { settled = true; drained = true; resolve(value); finish(); }
                        Reflect.apply(callback, this, [error, value]);
                    };
                    if (callbackIndex >= 0) submitted[callbackIndex] = complete;
                    else if (typeof submitted[0] === 'object' && submitted[0] !== null) submitted[0] = { ...submitted[0], callback: complete };
                }
                try {
                    let returned: unknown;
                    if (remaining !== undefined && submittable && typeof config === 'object' && config !== null) {
                        const descriptor = Object.getOwnPropertyDescriptor(config, 'query_timeout');
                        Object.defineProperty(config, 'query_timeout', { value: Math.max(1, remaining), configurable: true, writable: true });
                        try { returned = Reflect.apply(client.query, client, submitted); }
                        finally { if (descriptor) Object.defineProperty(config, 'query_timeout', descriptor); else Reflect.deleteProperty(config, 'query_timeout'); }
                    } else returned = Reflect.apply(client.query, client, submitted);
                    if (!callback && !submittable) {
                        void Promise.resolve(returned).then(value => { settled = true; drained = true; resolve(value); finish(); }, failure);
                    }
                }
                catch (error) { drained = true; failure(error); }
            });
        });
        return submittable ? config : callback ? undefined : result;
    };
    const facade = new Proxy(client, {
        get(target, property) {
            if (property === 'query') return query;
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    clients.set(client, facade);
    return facade;
}
