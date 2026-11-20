import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { ConversationLiveService } from '../../business/conversations/live.js';
import type { LiveAccount, LiveSubmission } from '../../business/ports/conversations-live.js';
import { asHttpFailure } from '../failures.js';
interface SocketIdentity {
    authenticate(request: {
        headers: IncomingMessage['headers'];
        method?: string;
        websocket?: boolean;
    }): Promise<LiveAccount>;
    browserSessions: {
        watch(request: IncomingMessage, expire: () => void): () => void;
        read(request: {
            headers: IncomingMessage['headers'];
            method: string;
        }, options: {
            websocket: boolean;
        }): Promise<unknown>;
    };
}
interface Subscription {
    requestId: string;
    after: number;
    waitingSince: number;
}
interface Upload {
    message: LiveSubmission;
    chunks: Buffer[];
    size: number;
}
function failure(error: unknown): {
    code?: string;
    status?: number;
    message?: string;
} { return error && typeof error === 'object' ? error : {}; }
import { BusinessError, fields, requireValue } from '../errors.js';
import { publicTaskStatus } from '../../business/admin/control.js';
import { socketAuthentication, authenticationCloseCode } from '../auth/socket-auth.js';
const terminal = (value: string) => ['completed', 'failed', 'cancelled'].includes(value);
export function createConversationSockets({ identity, live, ready }: {
    identity: SocketIdentity;
    live: ConversationLiveService;
    ready: Promise<unknown>;
}) {
    let closed = false;
    const server = new WebSocketServer({
        noServer: true,
        maxPayload: 512 * 1024,
        perMessageDeflate: false,
        handleProtocols: (protocols) => protocols.has('xinban.business.v1') ? 'xinban.business.v1' : false,
    });
    server.on('connection', (socket, request) => {
        let account: LiveAccount | undefined, authHeader: string | undefined, subscription: Subscription | null | undefined, upload: Upload | null | undefined, uploadTimer: ReturnType<typeof setTimeout> | undefined, polling = false, pollTimer: ReturnType<typeof setTimeout> | undefined, wakePending = false, unwatch = () => { }, lastAuth = 0, processing = Promise.resolve(), queued = 0;
        let revoked = false, unwatchSession = () => { };
        const authentication = socketAuthentication(socket, () => { revoked = true; });
        const send = (event: unknown) => {
            if (revoked || socket.readyState !== WebSocket.OPEN)
                return false;
            if (socket.bufferedAmount > 512 * 1024) {
                socket.close(1013, 'Consumer too slow');
                return false;
            }
            socket.send(event instanceof Buffer ? event : JSON.stringify(event));
            return true;
        };
        async function authorize() {
            const current = await identity.authenticate(authHeader
                ? { headers: { authorization: authHeader } }
                : { headers: request.headers, method: 'GET', websocket: true });
            await live.authorize(current, account?.id);
            requireValue(!revoked && socket.readyState === WebSocket.OPEN, 'session_expired', '连接已关闭。', 401);
            account = current;
            lastAuth = Date.now();
        }
        const resetUpload = () => {
            upload = null;
            clearTimeout(uploadTimer);
        };
        const clearSubscription = () => {
            subscription = null;
            unwatch();
            unwatch = () => { };
            clearTimeout(pollTimer);
        };
        function schedule(ms: number) {
            clearTimeout(pollTimer);
            if (subscription && socket.readyState === WebSocket.OPEN)
                pollTimer = setTimeout(poll, ms);
        }
        function wake() {
            if (wakePending)
                return;
            wakePending = true;
            if (!polling)
                schedule(50); // Coalesce audio fragments without delaying forever.
        }
        async function subscribe(rawRequestId: unknown, rawAfter: unknown = 0) {
            const { requestId, after } = live.subscription(rawRequestId, rawAfter);
            clearSubscription();
            subscription = { requestId, after, waitingSince: Date.now() };
            unwatch = live.watch(account!.id, requestId, wake);
            send({ type: 'task.subscribed', request_id: requestId });
            wakePending = false;
            wake();
        }
        async function submit(message: LiveSubmission, input: unknown) {
            await authorize();
            const task = await live.submit(account!, message, input);
            await subscribe(message.request_id);
            send({
                type: 'task.accepted',
                request_id: message.request_id,
                task_id: task.id,
                status: task.status,
                task_status: task.task_status || publicTaskStatus(task.status),
            });
        }
        async function command(data: Buffer, binary: boolean) {
            requireValue(!revoked && socket.readyState === WebSocket.OPEN, 'session_expired', '登录已过期。', 401);
            if (binary) {
                await ready;
                requireValue(!!upload, 'invalid_audio', '请先发送 audio.start。');
                requireValue(upload.size + data.length <= 262144, 'input_audio_too_long', '录音超过大小限制。');
                upload.chunks.push(Buffer.from(data));
                upload.size += data.length;
                return;
            }
            let e: unknown;
            try {
                e = JSON.parse(data.toString());
            }
            catch {
                throw new BusinessError(400, 'invalid_request', '无效事件 JSON。');
            }
            requireValue(e && typeof e === 'object' && !Array.isArray(e), 'invalid_request', '无效事件。');
            const event = e as Record<string, unknown>;
            if (event.type === 'authenticate') {
                fields(event, ['type', 'api_key']);
                requireValue(!account, 'already_authenticated', '连接已经认证。');
                requireValue(event.api_key === undefined || typeof event.api_key === 'string', 'invalid_request', '认证信息格式无效。');
                authentication.begin();
                authHeader = event.api_key ? 'Bearer ' + event.api_key : undefined;
                if (!authHeader)
                    unwatchSession = identity.browserSessions.watch(request, () => {
                        revoked = true;
                        clearSubscription();
                        resetUpload();
                        socket.close(1008, 'Session revoked');
                    });
                await ready;
                requireValue(!revoked && socket.readyState === WebSocket.OPEN, 'session_expired', '连接已关闭。', 401);
                await authorize();
                if (!authentication.complete())
                    return;
                send({ type: 'session.ready', protocol: 'xinban.business.v1' });
                return;
            }
            await ready;
            requireValue(!!account, 'unauthorized', '请先认证。', 401);
            if (event.type === 'ping') {
                send({ type: 'pong' });
                return;
            }
            if (event.type === 'task.subscribe') {
                fields(event, ['type', 'request_id', 'after_seq']);
                await authorize();
                await subscribe(event.request_id, event.after_seq || 0);
                return;
            }
            if (event.type === 'text.submit' || event.type === 'audio.start') {
                fields(event, [
                    'type',
                    'request_id',
                    'conversation_id',
                    'expected_revision',
                    'text',
                    'audio',
                ]);
                requireValue(!upload, 'upload_busy', '请先完成或取消当前录音。', 409);
                requireValue(event.audio === undefined || typeof event.audio === 'boolean', 'invalid_request', 'audio 必须是布尔值。');
                if (event.type === 'text.submit') {
                    await submit(event, { text: event.text });
                    return;
                }
                await authorize();
                await live.startAudio(account!, event.conversation_id);
                upload = { message: event, chunks: [], size: 0 };
                uploadTimer = setTimeout(() => {
                    resetUpload();
                    send({
                        type: 'error',
                        error: { code: 'audio_upload_timeout', message: '录音上传超时。' },
                    });
                }, 35000);
                send({
                    type: 'input.audio.ready',
                    request_id: event.request_id,
                    encoding: 'opus',
                    container: 'ogg',
                    sample_rate: 16000,
                    channels: 1,
                    max_bytes: 262144,
                    max_audio_ms: 30000,
                });
                return;
            }
            if (event.type === 'audio.commit') {
                fields(event, ['type', 'request_id']);
                requireValue(upload?.message.request_id === event.request_id && upload!.size > 0, 'invalid_audio', '没有匹配的录音。');
                const saved = upload!;
                resetUpload();
                await submit(saved.message, {
                    audio: Buffer.concat(saved.chunks).toString('base64'),
                });
                return;
            }
            if (event.type === 'task.cancel') {
                fields(event, ['type', 'request_id']);
                await authorize();
                if (upload?.message.request_id === event.request_id) {
                    resetUpload();
                    send({ type: 'task.cancelled', request_id: event.request_id });
                    return;
                }
                const task = await live.cancel(account!, event.request_id);
                send({
                    type: 'task.status',
                    request_id: event.request_id,
                    task_id: task.id,
                    status: task.status,
                    task_status: task.task_status || publicTaskStatus(task.status),
                });
                return;
            }
            throw new BusinessError(400, 'unsupported_event', '不支持此事件。');
        }
        socket.on('message', (raw, binary) => {
            const data = Buffer.isBuffer(raw) ? raw : raw instanceof ArrayBuffer ? Buffer.from(raw) : Buffer.concat(raw);
            queued += data.length;
            if (queued > 1024 * 1024) {
                socket.close(1013, 'Input too fast');
                return;
            }
            processing = processing
                .then(() => command(data, binary))
                .catch((error: unknown) => {
                const e = asHttpFailure(error);
                const problem = failure(e);
                resetUpload();
                send({
                    type: 'error',
                    error: {
                        code: problem.code || 'internal_error',
                        message: e instanceof BusinessError ? e.message : '操作未完成。',
                    },
                });
                if (!account) {
                    revoked = true;
                    authentication.stop();
                    socket.close(authenticationCloseCode(e), 'Authentication unavailable');
                }
                else if ([401, 403].includes(problem.status || 0))
                    socket.close(1008, 'Authorization failed');
            })
                .finally(() => {
                queued -= data.length;
            });
        });
        async function poll() {
            if (polling || !account || !subscription || socket.readyState !== WebSocket.OPEN)
                return;
            polling = true;
            wakePending = false;
            try {
                if (!authHeader)
                    await identity.browserSessions.read({ headers: request.headers, method: 'GET' }, { websocket: true });
                if (Date.now() - lastAuth > 15000)
                    await authorize();
                const active = subscription;
                if (!active)
                    return;
                const { job, events } = await live.read(account, active.requestId, active.after);
                if (subscription !== active || socket.readyState !== WebSocket.OPEN)
                    return;
                if (!job) {
                    if (Date.now() - active.waitingSince > 30000) {
                        clearSubscription();
                        send({ type: 'task.not_found', request_id: active.requestId });
                    }
                    return;
                }
                for (const row of events) {
                    const e = row.payload;
                    if (e.type === 'response.audio.data')
                        send(Buffer.from(e.data as string, 'base64'));
                    else
                        send({ ...e, request_id: active.requestId, seq: Number(row.seq) });
                    active.after = Number(row.seq);
                }
                if (events.length === 128)
                    wakePending = true;
                if (events.length < 128 && terminal(job.status)) {
                    clearSubscription();
                    send({
                        type: 'task.done',
                        request_id: active.requestId,
                        task_id: job.id,
                        status: job.status,
                        task_status: publicTaskStatus(job.status),
                        result: job.result,
                        error: job.error,
                    });
                }
            }
            catch (error) {
                const e = asHttpFailure(error);
                const problem = failure(e);
                send({
                    type: 'error',
                    error: {
                        code: problem.code || 'stream_unavailable',
                        message: e instanceof BusinessError ? e.message : '任务订阅不可用，请通过原任务查询结果。',
                    },
                });
                clearSubscription();
                resetUpload();
                socket.close([401, 403].includes(problem.status || 0) ? 1008 : 1011, 'Subscription unavailable');
            }
            finally {
                polling = false;
                // No subscription means no database polling. Five seconds is only a
                // recovery path for another worker, a restart or a missed local wake-up.
                schedule(wakePending ? 50 : 5000);
            }
        }
        socket.on('error', () => { });
        socket.on('close', () => {
            revoked = true;
            unwatchSession();
            authentication.stop();
            clearSubscription();
            resetUpload();
        });
    });
    return {
        upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
            if (server.clients.size >= 256 ||
                req.headers['sec-websocket-protocol'] !== 'xinban.business.v1') {
                socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
                return;
            }
            server.handleUpgrade(req, socket, head, (ws) => server.emit('connection', ws, req));
        },
        close() {
            if (closed)
                return;
            closed = true;
            for (const socket of server.clients)
                socket.terminate();
            server.close();
        },
    };
}
