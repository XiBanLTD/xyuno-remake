import { playerPlatform } from './player-platform';
import { appPath } from '../paths';
import { ApiError } from './api';
import { usesBrowserSession } from './browser-session';

export function opusBase64(bytes: Uint8Array) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(text);
}
/** One authenticated subscription per active turn. Text remains recoverable
 * through the durable task API even when its short-lived audio stream is lost. */
export class BusinessEvents {
  private socket?: WebSocket;
  private task?: AbortController;
  private timer?: ReturnType<typeof setInterval>;
  private cleanup?: () => void;
  private finish?: (error?: Error) => void;
  private subscribed = false;
  get connected() { return this.subscribed && (!!this.task || this.socket?.readyState === 1); }
  done: Promise<void> = Promise.resolve();
  constructor(private key: string) {}
  open(
    requestId: string,
    signal: AbortSignal,
    onEvent: (event: any) => void,
  ): Promise<void> {
    if (playerPlatform?.subscribe) {
      const subscribe = playerPlatform.subscribe;
      const task = this.task = new AbortController();
      return new Promise<void>((resolve, reject) => {
        this.done = subscribe(requestId, AbortSignal.any([signal, task.signal]), () => {
          this.subscribed = true;
          resolve();
        }).finally(() => { this.subscribed = false; });
        void this.done.catch(reject);
      });
    }
    const url = new URL(appPath('/api/v1/ws'), location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url, 'xinban.business.v1');
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    let ready = false,
      authenticating = true,
      terminal = false,
      resolveDone!: () => void,
      rejectDone!: (e: Error) => void;
    this.done = new Promise((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    void this.done.catch(() => {});
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const deadline = () => {
        clearTimeout(timer);
        timer = setTimeout(() => fail(new ApiError('connection_error', '任务订阅连接超时')), 10000);
      };
      const abort = () => fail(new ApiError('cancelled', '已停止语音播放'));
      this.cleanup = () => {
        clearTimeout(timer);
        clearInterval(this.timer);
        signal.removeEventListener('abort', abort);
      };
      const finish = (error?: Error) => {
        if (terminal) return;
        terminal = true;
        this.subscribed = false;
        this.cleanup?.();
        socket.close();
        if (error) {
          onEvent({ type: 'reset' });
          if (!ready) reject(error);
          rejectDone(error);
        } else resolveDone();
      };
      const fail = (error: Error) => finish(error);
      deadline();
      this.finish = finish;
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      socket.onopen = () =>
        socket.send(
          JSON.stringify({ type: 'authenticate', ...(usesBrowserSession(this.key) ? {} : { api_key: this.key }) }),
        );
      socket.onmessage = (event) => {
        if (terminal) return;
        if (event.data instanceof ArrayBuffer) {
          onEvent({
            type: 'response.audio.data',
            bytes: new Uint8Array(event.data),
          });
          return;
        }
        let e: any;
        try {
          e = JSON.parse(event.data);
        } catch {
          fail(new ApiError('invalid_response', '无效语音事件'));
          return;
        }
        if (e.request_id && e.request_id !== requestId) return;
        if (e.type === 'session.ready') {
          if (!authenticating) return;
          authenticating = false;
          // Authentication and subscription are separate server operations.
          // Only genuine progress starts the existing subscription deadline.
          deadline();
          socket.send(
            JSON.stringify({ type: 'task.subscribe', request_id: requestId }),
          );
          this.timer = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN)
              socket.send(JSON.stringify({ type: 'ping' }));
          }, 20000);
        } else if (e.type === 'task.subscribed') {
          ready = true;
          this.subscribed = true;
          clearTimeout(timer);
          resolve();
        } else if (e.type === 'task.done') {
          if (e.status !== 'completed') onEvent({ type: 'reset' });
          finish();
        } else if (e.type === 'error' || e.type === 'task.not_found')
          fail(
            new ApiError(
              e.error?.code || 'stream_unavailable',
              e.error?.message || '语音订阅已失效',
            ),
          );
        else if (
          e.type === 'reset' ||
          e.type === 'input.transcript.final' ||
          e.type === 'text.delta' ||
          e.type === 'text.final' ||
          e.type === 'response.text.delta' ||
          e.type === 'response.text.final' ||
          e.type === 'response.panel.patch' ||
          e.type.startsWith('response.audio.')
        ) {
          // Older gateways expose the durable event names directly.
          if (e.type === 'text.delta') onEvent({ ...e, type: 'response.text.delta' });
          else if (e.type === 'text.final') onEvent({ ...e, type: 'response.text.final' });
          else onEvent(e);
        }
      };
      socket.onerror = () =>
        fail(
          new ApiError('stream_unavailable', '语音连接异常，文字结果仍可查询'),
        );
      socket.onclose = () => {
        if (!terminal)
          fail(
            new ApiError(
              'stream_unavailable',
              '语音连接断开，文字结果仍可查询',
            ),
          );
      };
    });
  }
  close() {
    this.task?.abort();
    this.finish?.();
    this.cleanup?.();
    this.socket?.close();
    this.socket = undefined;
  }
}
