import { TASK_WAIT_TIMEOUT_MS, type Generation } from '../../../contracts/types';
import { ApiError, GatewayApi } from './api';

export interface GenerateArgs {
  conversationId?: string;
  prompt?: string;
  configurationId?: string;
  text: string;
  requestId: string;
  audio?: boolean;
  /** Request incremental text events when the selected route supports Agent streaming. */
  stream?: boolean;
  inputAudio?: Uint8Array;
  /** Cumulative text; the final event may replace already shown provisional text. */
  onDelta?: (text: string) => void;
  onTranscript?: (text: string) => void;
  onAudio?: (event: any) => void;
  /** Persist the binding before a generation is submitted, including first-use sessions. */
  onSession?: (session: {
    conversationId: string;
    revision: number;
  }) => void | Promise<void>;
}
interface Pending {
  args: GenerateArgs;
  resolve: (value: Generation) => void;
  reject: (error: Error) => void;
  text: string;
  transcript: string;
  finalSeen: boolean;
  submitted: boolean;
  binding: boolean;
  conversationId: string;
  revision: number;
  timer: ReturnType<typeof setTimeout>;
}

/** One connection, one active generation, multiple serially selected conversations. */
export class ChatConnection {
  private socket: WebSocket | null = null;
  private authenticated = false;
  private pending: Pending | null = null;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private api: GatewayApi;
  constructor(private key: string) {
    this.api = new GatewayApi(key);
  }

  generate(args: GenerateArgs): Promise<Generation> {
    if (this.pending)
      return Promise.reject(
        new ApiError('conversation_busy', '请等待当前回复结束'),
      );
    if (!args.text.trim() && !args.inputAudio?.length)
      return Promise.reject(
        new ApiError('invalid_request', '请输入内容或录制语音'),
      );
    if (args.inputAudio && args.inputAudio.length > 262144)
      return Promise.reject(
        new ApiError(
          'input_audio_too_long',
          '录音过长，请缩短后重试',
        ),
      );
    return new Promise((resolve, reject) => {
      const pending: Pending = {
        args,
        resolve,
        reject,
        text: '',
        transcript: '',
        finalSeen: false,
        submitted: false,
        binding: false,
        conversationId: args.conversationId || '',
        revision: 0,
        timer: setTimeout(
          () =>
            this.fail(
              new ApiError(
                'request_state_unknown',
                '这次回复超时了，正在自动查询结果…',
                0,
                {
                  requestId: args.requestId,
                  conversationId: this.pending?.conversationId,
                  timeout: true,
                },
              ),
            ),
          TASK_WAIT_TIMEOUT_MS,
        ),
      };
      this.pending = pending;
      if (this.socket?.readyState === WebSocket.OPEN && this.authenticated) {
        this.bind();
        return;
      }
      this.disconnect();
      const target = new URL('/gateway/v1/ws', location.href);
      target.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(target, 'lingxin.gateway.v1');
      this.socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.bind();
        this.heartbeat = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN)
            socket.send(
              JSON.stringify({ type: 'ping', nonce: String(Date.now()) }),
            );
        }, 20000);
      };
      socket.onmessage = (event) => {
        if (this.socket !== socket) return;
        if (event.data instanceof ArrayBuffer) {
          this.pending?.args.onAudio?.({
            type: 'response.audio.data',
            bytes: new Uint8Array(event.data),
          });
          return;
        }
        let message: any;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          this.fail(new ApiError('invalid_response', '客户端和服务端版本不一致，请刷新页面。'));
          return;
        }
        this.event(message);
      };
      socket.onerror = () => {
        if (this.socket === socket)
          this.fail(
            new ApiError(
              this.pending?.submitted
                ? 'request_state_unknown'
                : 'connection_error',
              this.pending?.submitted ? '连接断了，正在重连；这次回复可能已经生成。' : '连接断了，这次没发出去，内容还在输入框。',
              0,
              {
                requestId: this.pending?.args.requestId,
                conversationId: this.pending?.conversationId,
              },
            ),
          );
      };
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.fail(
          new ApiError(
            this.pending?.submitted
              ? 'request_state_unknown'
              : 'connection_error',
            this.pending?.submitted ? '连接断了，正在重连；这次回复可能已经生成。' : '连接断了，这次没发出去，内容还在输入框。',
            0,
            {
              requestId: this.pending?.args.requestId,
              conversationId: this.pending?.conversationId,
            },
          ),
        );
      };
    });
  }
  private send(message: Record<string, unknown>) {
    if (this.socket?.readyState !== WebSocket.OPEN)
      throw new ApiError('connection_error', '网络还没连上，正在重连…');
    this.socket.send(JSON.stringify(message));
  }
  private bind() {
    const p = this.pending;
    if (!p) return;
    p.binding = true;
    const message: Record<string, unknown> = {
      type: this.authenticated ? 'session.switch' : 'session.start',
    };
    if (!this.authenticated) message.api_key = this.key;
    if (p.args.conversationId) message.conversation_id = p.args.conversationId;
    else {
      if (p.args.prompt) message.prompt = p.args.prompt;
      if (p.args.configurationId)
        message.configuration_id = p.args.configurationId;
    }
    this.send(message);
  }
  private event(message: any) {
    const p = this.pending;
    if (!p) return;
    if (message.request_id && message.request_id !== p.args.requestId) return;
    if (message.type === 'error') {
      this.fail(
        new ApiError(
          message.error?.code || 'request_failed',
          message.error?.message || '这次回复没生成出来，请重试。',
          0,
          { requestId: p.args.requestId, conversationId: p.conversationId },
        ),
      );
      return;
    }
    if (message.type === 'session.ready') {
      this.authenticated = true;
      p.binding = false;
      p.conversationId = message.conversation_id;
      p.revision = message.revision;
      if (
        message.active_request_id &&
        message.active_request_id !== p.args.requestId
      ) {
        this.fail(
          new ApiError('conversation_busy', '这条回复还在生成，等它说完再发下一句。'),
        );
        return;
      }
      void Promise.resolve()
        .then(() =>
          p.args.onSession?.({
            conversationId: p.conversationId,
            revision: p.revision,
          }),
        )
        .then(() => {
          if (this.pending !== p) return;
          p.submitted = true;
          if (p.args.inputAudio)
            this.send({
              type: 'audio.start',
              request_id: p.args.requestId,
              turn_detection: 'manual',
              response_modalities: p.args.audio ? 'text_audio' : 'text',
            });
          else
            this.send({
              type: 'text.submit',
              request_id: p.args.requestId,
              text: p.args.text,
              expected_revision: p.revision,
              response_modalities: p.args.audio ? 'text_audio' : 'text',
              ...(p.args.stream === true ? { stream: true } : {}),
            });
        })
        .catch((error) => {
          if (this.pending === p) this.fail(error);
        });
      return;
    }
    if (message.type === 'input.audio.ready') {
      const audio = p.args.inputAudio;
      if (!audio) return;
      for (let offset = 0; offset < audio.length; offset += 16384)
        this.socket?.send(
          new Uint8Array(audio.subarray(offset, offset + 16384)),
        );
      this.send({ type: 'audio.commit', request_id: p.args.requestId });
      return;
    }
    if (message.type === 'response.text.delta') {
      p.text += String(message.text || '');
      p.args.onDelta?.(p.text);
      return;
    }
    if (message.type === 'response.text.final') {
      p.text = String(message.text || '');
      p.finalSeen = true;
      p.args.onDelta?.(p.text);
      return;
    }
    if (message.type === 'input.transcript.final') {
      p.transcript = String(message.text || '');
      p.args.onTranscript?.(p.transcript);
      return;
    }
    if (
      message.type === 'response.audio.start' ||
      message.type === 'response.audio.end'
    ) {
      p.args.onAudio?.(message);
      return;
    }
    if (message.type === 'request.status' || message.type === 'response.done') {
      if (message.status === 'completed') {
        if (message.result?.assistant_text !== undefined) {
          p.text = String(message.result.assistant_text);
          p.finalSeen = true;
          p.transcript = message.result.user_text || p.transcript;
          p.args.onDelta?.(p.text);
        }
        if (p.finalSeen) {
          this.complete(p, message);
          return;
        }
        // A replay may return status without replaying deltas/audio. Read the persisted result.
        void this.api
          .request(
            `/gateway/v1/requests/${encodeURIComponent(p.args.requestId)}`,
          )
          .then((result) => {
            if (this.pending !== p) return;
            if (
              result.status !== 'completed' ||
              typeof result.result?.assistant_text !== 'string'
            ) {
              this.fail(
                new ApiError(
                  'request_state_unknown',
                  '上一次回复还没确认，先点「查结果」。',
                ),
              );
              return;
            }
            p.text = result.result.assistant_text;
            p.transcript = result.result.user_text || p.transcript;
            p.finalSeen = true;
            p.args.onDelta?.(p.text);
            this.complete(p, result);
          })
          .catch((error) => {
            if (this.pending === p) this.fail(error);
          });
      } else if (message.status === 'running')
        this.fail(
          new ApiError(
            'request_state_unknown',
            '这条回复还在生成，请稍后再查。',
            0,
            { requestId: p.args.requestId, conversationId: p.conversationId },
          ),
        );
      else
        this.fail(
          new ApiError(
            message.error?.code ||
              (message.status === 'cancelled' ? 'cancelled' : 'request_failed'),
            message.error?.message ||
              (message.status === 'cancelled'
                ? '已停止本次回复'
                : '这次回复没拿到内容，可以点「重新生成」。'),
            0,
            {
              requestId: p.args.requestId,
              conversationId: p.conversationId,
              terminalStatus: message.status,
            },
          ),
        );
    }
  }
  private complete(p: Pending, result: any) {
    if (this.pending !== p) return;
    clearTimeout(p.timer);
    this.pending = null;
    p.resolve({
      conversationId: p.conversationId,
      revision: result.conversation_revision ?? p.revision + 1,
      text: p.text,
      requestId: p.args.requestId,
      ...(p.transcript ? { transcript: p.transcript } : {}),
    });
  }
  private fail(error: Error) {
    const p = this.pending;
    this.pending = null;
    if (p) {
      clearTimeout(p.timer);
      Object.assign(error, {
        details: {
          requestId: p.args.requestId,
          conversationId: p.conversationId,
          submitted: p.submitted,
          ...(error as ApiError).details,
        },
      });
      p.args.onAudio?.({ type: 'reset' });
      p.reject(error);
    }
    this.disconnect();
  }
  private disconnect() {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    const socket = this.socket;
    this.socket = null;
    this.authenticated = false;
    if (socket) {
      socket.onclose = null;
      socket.onerror = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.close();
    }
  }
  cancel(): void {
    const p = this.pending;
    if (p?.submitted && this.socket?.readyState === WebSocket.OPEN)
      this.send({ type: 'response.cancel', request_id: p.args.requestId });
    this.fail(
      new ApiError('cancelled', '已停止本次回复', 0, {
        requestId: p?.args.requestId,
        conversationId: p?.conversationId,
      }),
    );
  }
  close(): void {
    if (this.pending) this.cancel();
    else this.disconnect();
  }
}
