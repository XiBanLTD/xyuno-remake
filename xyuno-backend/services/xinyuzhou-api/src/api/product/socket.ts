import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
export interface SocialSocketAccount {
    id: string;
    grants?: string[];
    tenant_id?: string;
}
export interface SocketCredentials {
    headers: IncomingMessage['headers'];
    method?: string;
    websocket?: boolean;
}
export interface SocialSocketIdentity {
    authenticate(request: SocketCredentials): Promise<SocialSocketAccount>;
    browserSessions: {
        watch(request: IncomingMessage, expire: () => void): () => void;
        read(request: SocketCredentials, options: {
            websocket: boolean;
        }): Promise<unknown>;
    };
}
export interface SocialSocketProduct {
    flushLikeNotifications(): Promise<unknown>;
    readEvents(account: SocialSocketAccount, cursor: number): Promise<Array<{
        seq: string | number;
        [key: string]: unknown;
    }>>;
    enforce(account: SocialSocketAccount): Promise<unknown>;
    watchEvents(accountId: string, wake: () => void): () => void;
}
import { WebSocketServer, WebSocket } from 'ws';
import { socketAuthentication, authenticationCloseCode } from '../auth/socket-auth.js';
import { requireValue } from '../errors.js';
export function productSockets({ identity, product, ready, background = true }: {
    identity: SocialSocketIdentity;
    product: SocialSocketProduct;
    ready: Promise<unknown>;
    background?: boolean;
}) {
    let flushing = false, stopped = false;
    let flushOperation: Promise<void> = Promise.resolve();
    const flush = background ? setInterval(() => {
        if (flushing || stopped)
            return;
        flushing = true;
        flushOperation = (async () => {
        try {
            await ready;
            if (!stopped)
                await product.flushLikeNotifications();
        }
        catch { /* Durable batches remain pending for the next tick. */ }
        finally {
            flushing = false;
        }
        })();
    }, 1500) : undefined;
    flush?.unref();
    const server = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false,
        handleProtocols: p => p.has('xinban.social.v1') ? 'xinban.social.v1' : false });
    server.on('connection', (socket, request) => {
        let account: SocialSocketAccount | undefined, authorization: string | undefined, cursor = 0, querying = false, lastAuth = 0, authenticating = false;
        // Each connection picks its own deadline, never later than the existing
        // 30-second permission window. Event delivery still reauthorizes eagerly.
        let recheckMs = 25000 + Math.floor(Math.random() * 5000);
        let revoked = false, unwatchSession = () => { }, unwatchEvents = () => { }, timer: ReturnType<typeof setTimeout> | undefined, pending = false;
        const send = (event: unknown) => {
            if (revoked)
                return;
            if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 262144)
                socket.send(JSON.stringify(event));
            else
                socket.close(1013, 'Slow consumer');
        };
        const authentication = socketAuthentication(socket, () => { revoked = true; });
        const credentials = (): SocketCredentials => authorization ? { headers: { authorization } }
            : { headers: request.headers, method: 'GET', websocket: true };
        const authorize = async () => {
            const fresh = await identity.authenticate(credentials());
            requireValue((!account || fresh.id === account.id) && fresh.grants?.includes('history:read'), 'permission_denied', '没有消息读取权限。', 403);
            requireValue(!revoked && socket.readyState === WebSocket.OPEN, 'session_expired', '连接已关闭。', 401);
            account = fresh;
            lastAuth = Date.now();
            recheckMs = 25000 + Math.floor(Math.random() * 5000);
        };
        const schedule = (ms: number) => {
            clearTimeout(timer);
            if (!revoked && !stopped && socket.readyState === WebSocket.OPEN) {
                timer = setTimeout(() => void poll(), ms);
                timer.unref();
            }
        };
        const wake = () => {
            if (pending)
                return;
            pending = true;
            if (!querying)
                schedule(50);
        };
        const poll = async () => {
            if (!account || querying || revoked || socket.readyState !== WebSocket.OPEN)
                return;
            querying = true;
            pending = false;
            try {
                let authorized = false;
                if (Date.now() - lastAuth >= recheckMs) {
                    await authorize();
                    authorized = true;
                }
                else if (!authorization)
                    await identity.browserSessions.read(credentials(), { websocket: true });
                const items = await product.readEvents(account, cursor);
                // An event wake must not send data with stale upstream permissions.
                if (items.length && !authorized) {
                    await authorize();
                    await product.enforce(account!);
                }
                if (!authorization && items.length)
                    await identity.browserSessions.read(credentials(), { websocket: true });
                if (revoked || socket.readyState !== WebSocket.OPEN)
                    return;
                for (const row of items) {
                    const seq = Number(row.seq);
                    if (seq <= cursor)
                        continue;
                    send({ type: 'social.event', ...row });
                    cursor = seq;
                }
                if (items.length === 100)
                    pending = true;
            }
            catch (error) {
                send({ type: 'error', error: { code: 'social_unavailable', message: '社交通道暂不可用，请重新连接。' } });
                socket.close(authenticationCloseCode(error), 'Authorization or service unavailable');
            }
            finally {
                querying = false;
                schedule(pending ? 50 : Math.max(50, recheckMs - (Date.now() - lastAuth)));
            }
        };
        socket.on('message', async (raw) => {
            try {
                if (revoked || socket.readyState !== WebSocket.OPEN)
                    return;
                const parsed: unknown = JSON.parse(raw.toString());
                const message = parsed as Record<string, unknown>;
                requireValue(message && typeof message === 'object' && !Array.isArray(message), 'invalid_request', '无效认证帧。');
                if (message.type === 'ping') {
                    send({ type: 'pong' });
                    return;
                }
                requireValue(!account && !authenticating && message.type === 'authenticate' &&
                    (message.api_key === undefined || typeof message.api_key === 'string'), 'invalid_request', '无效认证帧。');
                const after = message.after_seq ?? 0;
                requireValue(typeof after === 'number' && Number.isSafeInteger(after) && after >= 0, 'invalid_cursor', '无效消息游标。');
                authenticating = true;
                authentication.begin();
                authorization = message.api_key ? 'Bearer ' + message.api_key : undefined;
                if (!authorization)
                    unwatchSession = identity.browserSessions.watch(request, () => {
                        revoked = true;
                        socket.close(1008, 'Session revoked');
                    });
                await ready;
                if (revoked || socket.readyState !== WebSocket.OPEN)
                    return;
                await authorize();
                if (revoked || socket.readyState !== WebSocket.OPEN)
                    return;
                cursor = after;
                if (!authentication.complete())
                    return;
                unwatchEvents = product.watchEvents(account!.id, wake);
                send({ type: 'session.ready', protocol: 'xinban.social.v1' });
                wake();
            }
            catch (error) {
                revoked = true;
                authentication.stop();
                socket.close(authenticationCloseCode(error), 'Invalid or unavailable authentication');
            }
        });
        socket.on('error', () => { });
        socket.on('close', () => {
            revoked = true;
            unwatchSession();
            unwatchEvents();
            clearTimeout(timer);
            authentication.stop();
        });
    });
    return {
        drain: () => flushOperation,
        upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => server.handleUpgrade(req, socket, head, ws => server.emit('connection', ws, req)),
        close: () => {
            stopped = true;
            clearInterval(flush);
            for (const socket of server.clients)
                socket.close(1001, 'Server restarting');
            server.close();
        },
    };
}
