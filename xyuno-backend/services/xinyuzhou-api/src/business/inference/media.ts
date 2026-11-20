import type { MediaConnection, InferenceAccount, InferenceRequest, InferenceOptions, InferenceResult } from '../ports/inference.js';
import { BusinessError, requireValue } from '../rules.js';
import { OggOpusOutput } from './ogg.js';
// Private stateless execution socket. Only the business server sends context;
// no gateway conversation or gateway-managed history is created.
export async function generateMedia(gateway: MediaConnection, account: InferenceAccount, request: InferenceRequest, { requestId, configuration, signal, onEvent, onUsage, billingPurpose = 'user', parentRequestId }: InferenceOptions) {
    const input = request.audio?.input
        ? Buffer.from(request.audio.input, 'base64')
        : null;
    if (input)
        requireValue(input.length <= 262144 && input.length > 0, 'invalid_audio', 'Opus 录音超出大小限制。');
    const bounded = AbortSignal.any([
        signal || new AbortController().signal,
        AbortSignal.timeout(gateway.timeout),
    ]);
    bounded.throwIfAborted();
    const socket = gateway.connect(billingPurpose, parentRequestId);
    return new Promise<InferenceResult>((resolve, reject) => {
        let finished = false, submitted = false, text = '', transcript = '', finalSeen = false;
        let audioValidator: OggOpusOutput;
        let audioOpen = false, audioBytes = 0, audioStarted = false;
        let queued = 0, chain = Promise.resolve();
        const emit = async (event: unknown) => {
            if (onEvent)
                await onEvent(event);
        };
        const finish = (error: unknown, result?: InferenceResult) => {
            if (finished)
                return;
            finished = true;
            bounded.removeEventListener('abort', abort);
            clearInterval(heartbeat);
            socket.terminate();
            if (error)
                reject(error);
            else
                resolve(result!);
        };
        const abort = () => finish(bounded.reason ||
            new BusinessError('conflict', 'cancelled', '语音请求已停止。'));
        const send = (event: unknown) => {
            if (!finished && socket.readyState === 1)
                socket.send(JSON.stringify(event));
        };
        const heartbeat = setInterval(() => send({ type: 'ping', nonce: String(Date.now()) }), 20000);
        heartbeat.unref();
        bounded.addEventListener('abort', abort, { once: true });
        if (bounded.aborted) {
            abort();
            return;
        }
        socket.on('open', () => send({
            type: 'session.start',
            api_key: account.credential,
            configuration_id: configuration || '',
        }));
        socket.on('error', () => finish(new BusinessError('unavailable', 'inference_unavailable', '语音执行服务暂不可用，正在确认原请求。')));
        socket.on('close', () => {
            // Drain events already read before interpreting a transport close.
            chain
                .then(() => finish(new BusinessError('unavailable', 'inference_unavailable', submitted ? '语音连接断开，正在确认原请求。' : '语音连接未建立。')))
                .catch((e) => finish(e));
        });
        async function event(bytes: Buffer, binary: boolean) {
            if (finished)
                return;
            if (binary) {
                requireValue(audioOpen, 'upstream_protocol_error', '缺少音频开始事件。', 'upstream');
                audioBytes += bytes.length;
                audioValidator.append(bytes);
                requireValue(audioBytes <= 16 * 1024 * 1024, 'audio_too_large', '回复音频超过大小限制。', 'upstream');
                await emit({
                    type: 'response.audio.data',
                    data: bytes.toString('base64'),
                });
                return;
            }
            let e: {
                request_id?: string;
                type: string;
                error?: {
                    code?: string;
                    message?: string;
                };
                text: string;
                encoding: string;
                channels: number;
                audio_id: string;
                sample_rate: number;
                reason: string;
                status: string;
                usage?: unknown;
                result?: {
                    assistant_text?: string;
                    user_text?: string;
                };
            };
            try {
                e = JSON.parse(bytes.toString());
            }
            catch {
                throw new BusinessError('upstream', 'upstream_protocol_error', '无法解析语音事件。');
            }
            if (e.request_id && e.request_id !== requestId)
                return;
            if (e.usage != null && ['response.done', 'request.status', 'error'].includes(e.type) && onUsage)
                await onUsage(e.usage);
            if (e.type === 'error')
                throw new BusinessError('upstream', e.error?.code || 'upstream_protocol_error', e.error?.message || '语音请求失败。');
            if (e.type === 'session.ready') {
                submitted = true;
                send({
                    type: input ? 'audio.start' : 'text.submit',
                    request_id: requestId,
                    messages: request.messages,
                    response_modalities: request.audio?.output ? 'text_audio' : 'text',
                    ...(input ? { turn_detection: 'manual' } : {}),
                });
            }
            else if (e.type === 'input.audio.ready') {
                requireValue(!!input, 'upstream_protocol_error', '意外的音频上传事件。', 'upstream');
                for (let at = 0; at < input.length; at += 16384)
                    socket.send(input.subarray(at, at + 16384));
                send({ type: 'audio.commit', request_id: requestId });
            }
            else if (e.type === 'input.transcript.final') {
                transcript = e.text;
                await emit({ type: e.type, text: transcript });
            }
            else if (e.type === 'response.text.final') {
                text = e.text;
                finalSeen = true;
            }
            else if (e.type === 'response.audio.start') {
                requireValue(!audioOpen && e.encoding === 'opus' && e.channels === 1, 'unsupported_audio_format', '只接受单声道 Opus 回复。', 'upstream');
                audioOpen = true;
                audioStarted = true;
                audioValidator = new OggOpusOutput();
                await emit({
                    type: e.type,
                    audio_id: e.audio_id,
                    encoding: e.encoding,
                    sample_rate: e.sample_rate,
                    channels: e.channels,
                });
            }
            else if (e.type === 'response.audio.end') {
                requireValue(audioOpen, 'upstream_protocol_error', '缺少音频开始事件。', 'upstream');
                audioValidator.finish();
                audioOpen = false;
                await emit({ type: e.type, audio_id: e.audio_id, reason: e.reason });
                requireValue(e.reason === 'completed', 'incomplete_audio', '回复音频没有完整结束。', 'upstream');
            }
            else if (e.type === 'response.done' || e.type === 'request.status') {
                if (e.status === 'running')
                    throw new BusinessError('conflict', 'request_in_progress', '原请求仍在运行。');
                requireValue(e.status === 'completed', e.error?.code || 'upstream_protocol_error', '语音请求没有完成。', 'upstream');
                const replay = e.type === 'request.status';
                if (replay) {
                    text = e.result?.assistant_text || '';
                    transcript = e.result?.user_text || '';
                    finalSeen = true;
                }
                requireValue(finalSeen && typeof text === 'string' && text.trim(), 'empty_response', '没有完整文本回复。', 'upstream');
                requireValue(!input || (typeof transcript === 'string' && transcript.trim()), 'no_speech', '没有语音转写结果。', 'unprocessable');
                requireValue(replay ||
                    !request.audio?.output ||
                    (audioStarted && audioBytes > 0 && !audioOpen), 'incomplete_audio', '回复音频未完整结束。', 'upstream');
                finish(null, {
                    text,
                    transcript: input ? transcript : undefined,
                    usage: e.usage ?? null,
                    request_id: requestId,
                    audio_replayed: !replay,
                });
            }
        }
        socket.on('message', (data, binary) => {
            if (finished)
                return;
            const bytes = Buffer.from(data);
            queued += bytes.length;
            if (queued > 1024 * 1024) {
                finish(new BusinessError('unavailable', 'audio_backpressure', '音频写入过慢，请稍后重试。'));
                return;
            }
            socket.pause();
            chain = chain
                .then(() => event(bytes, binary))
                .catch((e) => finish(e))
                .finally(() => {
                queued -= bytes.length;
                if (!finished && queued === 0)
                    socket.resume();
            });
        });
    });
}
