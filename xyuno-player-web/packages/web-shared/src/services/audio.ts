import { ApiError } from './api';
import { appPath } from '../paths';

let recorderLibrary: Promise<void> | undefined;
function loadRecorder(): Promise<void> {
  if ((window as any).Recorder) return Promise.resolve();
  if (!recorderLibrary)
    recorderLibrary = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = appPath('/vendor/recorder.min.js');
      script.onload = () => resolve();
      script.onerror = () => {
        recorderLibrary = undefined;
        script.remove();
        reject(new ApiError('audio_unavailable', '无法载入 Opus 录音组件'));
      };
      document.head.append(script);
    });
  return recorderLibrary;
}

/** Always encodes Ogg/Opus mono at 16 kHz; never uploads browser-default WebM. */
export class OpusRecorder {
  private recorder: any;
  private result: Uint8Array | null = null;
  private ending: Promise<Uint8Array> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private epoch = 0;
  recording = false;
  static supported(): boolean {
    return (
      !!navigator.mediaDevices?.getUserMedia &&
      !!window.AudioContext &&
      !!window.WebAssembly
    );
  }
  async prepare(): Promise<void> {
    await loadRecorder();
  }
  async start(onLimit?: () => void): Promise<void> {
    if (this.recording || this.recorder)
      throw new ApiError('recording_busy', '录音正在进行');
    if (!OpusRecorder.supported())
      throw new ApiError(
        'audio_unavailable',
        '此浏览器无法录音，请使用 HTTPS 或 localhost 并允许麦克风权限',
      );
    const epoch = ++this.epoch;
    this.result = null;
    this.ending = null;
    await loadRecorder();
    if (epoch !== this.epoch) throw new ApiError('cancelled', '录音已取消');
    const Constructor = (window as any).Recorder;
    const recorder = new Constructor({
      encoderPath: appPath('/vendor/encoderWorker.min.js'),
      numberOfChannels: 1,
      encoderSampleRate: 16000,
      originalSampleRateOverride: 16000,
      encoderApplication: 2048,
      encoderBitRate: 24000,
      encoderFrameSize: 20,
      maxFramesPerPage: 5,
      streamPages: false,
      mediaTrackConstraints: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.recorder = recorder;
    recorder.ondataavailable = (data: Uint8Array) => {
      if (epoch === this.epoch) this.result = new Uint8Array(data);
    };
    try {
      await recorder.start();
      if (epoch !== this.epoch) throw new ApiError('cancelled', '录音已取消');
      this.recording = true;
      this.timer = setTimeout(() => {
        void this.stop()
          .then(() => onLimit?.())
          .catch(() => onLimit?.());
      }, 28000);
    } catch (error) {
      if (this.recorder === recorder) this.recorder = null;
      try {
        await recorder.close();
      } catch {
        /* Startup may have failed before an encoder was allocated. */
      }
      throw error;
    }
  }
  stop(): Promise<Uint8Array> {
    if (this.ending) return this.ending;
    if (!this.recorder)
      return this.result
        ? Promise.resolve(this.result)
        : Promise.reject(new ApiError('no_audio', '没有可用录音'));
    const recorder = this.recorder,
      epoch = this.epoch;
    this.recording = false;
    clearTimeout(this.timer);
    this.ending = (async () => {
      try {
        await recorder.stop();
      } finally {
        await recorder.close();
        if (this.recorder === recorder) this.recorder = null;
      }
      if (epoch !== this.epoch) throw new ApiError('cancelled', '录音已取消');
      if (!this.result?.length)
        throw new ApiError('no_audio', '未录到声音，请重试');
      if (this.result.length > 262144)
        throw new ApiError('input_audio_too_long', '录音过大，请缩短录音');
      return this.result;
    })();
    return this.ending;
  }
  cancel(): void {
    ++this.epoch;
    clearTimeout(this.timer);
    // Pending getUserMedia may still hand a stream to the encoder. start()
    // closes it after that handoff; stop() already owns cleanup while flushing.
    const closeNow = this.recording;
    this.recording = false;
    this.result = null;
    const recorder = this.recorder;
    this.recorder = null;
    this.ending = null;
    if (recorder && closeNow)
      try {
        void Promise.resolve(recorder.close()).catch(() => {});
      } catch {
        /* Start may still be asking for microphone permission. */
      }
  }
}

/** Reassembles arbitrary WebSocket fragments into complete Ogg pages. */
class OggPages {
  private bytes = new Uint8Array(0);
  constructor(private page: (bytes: Uint8Array) => void) {}
  append(chunk: Uint8Array) {
    if (this.bytes.length + chunk.length > 1024 * 1024)
      throw new Error('音频过大，暂时无法播放');
    const merged = new Uint8Array(this.bytes.length + chunk.length);
    merged.set(this.bytes);
    merged.set(chunk, this.bytes.length);
    let offset = 0;
    while (merged.length - offset >= 27) {
      if (
        merged[offset] !== 79 ||
        merged[offset + 1] !== 103 ||
        merged[offset + 2] !== 103 ||
        merged[offset + 3] !== 83 ||
        merged[offset + 4] !== 0
      )
        throw new Error('音频格式无效，暂时无法播放');
      const segments = merged[offset + 26]!,
        header = 27 + segments;
      if (merged.length - offset < header) break;
      let size = header;
      for (let i = 0; i < segments; i++) size += merged[offset + 27 + i]!;
      if (merged.length - offset < size) break;
      this.page(merged.slice(offset, offset + size));
      offset += size;
    }
    this.bytes = merged.slice(offset);
  }
  finish() {
    if (this.bytes.length) throw new Error('音频数据不完整，暂时无法播放');
  }
}
interface AudioSegment {
  worker: Worker;
  frames: Float32Array[][];
  finished: boolean;
  ending: boolean;
  seconds: number;
}

/** Opus stays compressed on the network; PCM exists only inside local playback. */
export class StreamAudioPlayer {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private muted = false;
  private pages: OggPages | null = null;
  private current: AudioSegment | null = null;
  private segments: AudioSegment[] = [];
  private sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private pumpTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  constructor(
    private onError?: (message: string) => void,
    private onPlaying?: (playing: boolean) => void,
  ) {}
  /** Call while handling the user's send/record button to satisfy autoplay policy. */
  async prepare(): Promise<void> {
    this.stopped = false;
    if (!this.context || this.context.state === 'closed')
      this.context = new AudioContext();
    if (!this.gain) { this.gain = this.context.createGain(); this.gain.connect(this.context.destination); }
    this.gain.gain.value = this.muted ? 0 : 1;
    if (this.context.state === 'suspended') await this.context.resume();
  }
  setMuted(muted: boolean): void { this.muted = muted; if (this.gain) this.gain.gain.value = muted ? 0 : 1; }
  handle(event: any): void {
    if (event.type === 'response.audio.reset') {
      // A new execution discards stale decoder state without changing whether
      // the user has allowed or explicitly stopped playback for this turn.
      const stopped = this.stopped;
      this.stop();
      this.stopped = stopped;
      return;
    }
    if (event.type === 'reset') {
      this.stop();
      return;
    }
    if (this.stopped) return;
    try {
      if (event.type === 'response.audio.start') {
        if (event.encoding !== 'opus') throw new Error('暂时无法播放此格式的音频');
        if (!this.context || this.context.state !== 'running')
          throw new Error('请先点击发送以允许浏览器播放声音');
        this.finishStream();
        this.pages = new OggPages((page) => this.decodePage(page));
      } else if (event.type === 'response.audio.data') {
        if (!this.pages) throw new Error('音频数据不完整，暂时无法播放');
        this.pages.append(
          event.bytes instanceof Uint8Array
            ? event.bytes
            : new Uint8Array(event.bytes),
        );
      } else if (event.type === 'response.audio.end') {
        if (event.reason && event.reason !== 'completed') {
          this.stop();
          return;
        }
        this.finishStream();
      }
    } catch (error) {
      this.fail(error);
    }
  }
  private decodePage(page: Uint8Array) {
    if (page[5]! & 2) {
      this.finishSegment();
      const header = 27 + page[26]!;
      if (
        new TextDecoder().decode(page.slice(header, header + 8)) !==
          'OpusHead' ||
        ![1, 2].includes(page[header + 9]!)
      )
        throw new Error('暂时无法播放这段音频');
      const worker = new Worker(appPath('/vendor/decoderWorker.min.js'));
      const segment: AudioSegment = {
        worker,
        frames: [],
        finished: false,
        ending: false,
        seconds: 0,
      };
      this.current = segment;
      this.segments.push(segment);
      worker.onmessage = (event) => {
        if (this.stopped || !this.segments.includes(segment)) return;
        if (event.data === null) {
          segment.finished = true;
          worker.terminate();
          this.pump();
          return;
        }
        if (
          !Array.isArray(event.data) ||
          !(event.data[0] instanceof Float32Array)
        ) {
          this.fail(new Error('音频解码数据无效'));
          return;
        }
        segment.seconds += event.data[0].length / 48000;
        if (this.segments.reduce((sum, s) => sum + s.seconds, 0) > 180) {
          this.fail(new Error('音频播放缓冲已满'));
          return;
        }
        segment.frames.push(event.data);
        this.pump();
      };
      worker.onerror = () =>
        this.fail(new Error('Opus 解码器无法启动或解码失败'));
      worker.postMessage({
        command: 'init',
        decoderSampleRate: 48000,
        outputBufferSampleRate: 48000,
        bufferLength: 2048,
      });
    }
    if (!this.current || this.current.finished)
      throw new Error('音频数据不完整，暂时无法播放');
    this.current.worker.postMessage({ command: 'decode', pages: page }, [
      page.buffer,
    ]);
  }
  private finishSegment() {
    const segment = this.current;
    this.current = null;
    if (segment && !segment.finished && !segment.ending) {
      segment.ending = true;
      segment.worker.postMessage({ command: 'done' });
    }
  }
  private finishStream() {
    this.pages?.finish();
    this.pages = null;
    this.finishSegment();
  }
  private pump() {
    clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
    const context = this.context;
    if (!context || this.stopped) return;
    while (this.segments.length) {
      const segment = this.segments[0]!;
      if (this.nextTime - context.currentTime > 3) break;
      const channels = segment.frames.shift();
      if (channels) {
        const length = channels[0]!.length,
          buffer = context.createBuffer(channels.length, length, 48000);
        channels.forEach((channel, index) =>
          buffer.copyToChannel(new Float32Array(channel), index),
        );
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(this.gain || context.destination);
        this.nextTime = Math.max(this.nextTime, context.currentTime + 0.025);
        source.start(this.nextTime);
        this.nextTime += buffer.duration;
        segment.seconds -= buffer.duration;
        this.sources.add(source);
        this.onPlaying?.(true);
        source.onended = () => {
          source.disconnect();
          this.sources.delete(source);
          if (!this.sources.size && !this.segments.length)
            this.onPlaying?.(false);
        };
      } else if (segment.finished) this.segments.shift();
      else break;
    }
    if (this.segments.length)
      this.pumpTimer = setTimeout(() => this.pump(), 40);
  }
  private fail(error: unknown) {
    this.stop();
    this.onError?.(error instanceof Error ? error.message : '音频播放失败');
  }
  stop(): void {
    this.stopped = true;
    clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
    this.segments.forEach((segment) => segment.worker.terminate());
    this.segments = [];
    this.current = null;
    this.pages = null;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* Already ended. */
      }
      source.disconnect();
    }
    this.sources.clear();
    this.nextTime = 0;
    this.onPlaying?.(false);
  }
  close(): void {
    this.stop();
    if (this.context) void this.context.close();
    this.context = null;
    this.gain = null;
  }
}
