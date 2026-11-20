import { app } from '../store';
import { appPath } from '../paths';
import { browserSessionHeaders, usesBrowserSession } from './browser-session';
import { productRequest } from './product';
import { StreamAudioPlayer } from './audio';

let activeAudio: VoiceStream | undefined;
const submissions = new Map<string, Promise<void>>();

/** Prepared during the click gesture; only the caller owns playback and cancellation. */
export class VoiceStream {
  private controller = new AbortController();
  private player: StreamAudioPlayer;
  private failure = '';
  private jobId = '';
  private key = app.key;
  attach(id: string) { this.jobId = id; if(this.controller.signal.aborted) this.cancelJob(); }
  private cancelJob() {
    if(this.jobId && this.key===app.key) void productRequest('/voices/jobs/'+encodeURIComponent(this.jobId)+'/cancel','POST',{}).catch(()=>{});
  }
  constructor(onPlaying: (playing: boolean) => void) {
    this.player = new StreamAudioPlayer(message => {
      this.failure = message; this.controller.abort();
    }, onPlaying);
  }
  setMuted(muted: boolean) { this.player.setMuted(muted); }
  prepare() {
    this.controller.signal.throwIfAborted();
    if (activeAudio !== this) activeAudio?.close();
    activeAudio = this;
    return this.player.prepare();
  }
  close() {
    this.controller.abort(); this.player.close(); this.cancelJob();
    if (activeAudio === this) activeAudio = undefined;
  }
  async start(path: string, body: unknown = {}): Promise<{ id: string }> {
    // Order submissions, not playback: skip superseded clicks even when an older
    // POST is still returning its job ID. The server drains the old audio worker.
    const previous = submissions.get(this.key);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    submissions.set(this.key, pending);
    const requireCurrent = () => {
      this.controller.signal.throwIfAborted();
      if (this.key !== app.key || activeAudio !== this) throw new DOMException('音频请求已切换', 'AbortError');
    };
    try {
      await previous;
      requireCurrent();
      const job = await productRequest(path, 'POST', body);
      this.attach(job.id);
      requireCurrent();
      return job;
    } finally {
      release();
      if (submissions.get(this.key) === pending) submissions.delete(this.key);
    }
  }
  async play(id: string): Promise<string> {
    this.attach(id); this.controller.signal.throwIfAborted();
    const key = app.key;
    let started = false, completed = false;
    const response = await fetch(appPath('/api/v1/voices/jobs/'+encodeURIComponent(id)+'/stream'), {
      headers: usesBrowserSession(key) ? browserSessionHeaders(key) : {Authorization:'Bearer '+key},
      credentials:'same-origin',cache:'no-store',signal:this.controller.signal,
    });
    if (!response.ok) {
      const body = await response.json(); throw new Error(body.error?.message || '无法连接语音服务。');
    }
    const reader=response.body?.getReader(); if(!reader)throw new Error('浏览器不支持流式音频。');
    const decoder=new TextDecoder(); let pending='';
    // Keep the compressed stream for replay. The player already receives these
    // exact bytes; fetching the completed WAV again only adds a second network
    // request and a server-side decode after playback has finished.
    const replayChunks: Uint8Array[] = [];
    let replayBytes = 0;
    try {
      while(true) {
        const {done,value}=await reader.read();
        if(key!==app.key)throw new Error('账号已切换');
        if(done)break;
        pending+=decoder.decode(value,{stream:true});
        if(pending.length>1024*1024)throw new Error('语音数据异常。');
        let end;
        while((end=pending.indexOf('\n'))>=0){
          const line=pending.slice(0,end);pending=pending.slice(end+1);if(!line)continue;
          const frame=JSON.parse(line);
          if(frame.data){
            const bytes = Uint8Array.from(atob(frame.data),c=>c.charCodeAt(0));
            replayBytes += bytes.byteLength;
            if (replayBytes > 8 * 1024 * 1024) throw new Error('语音数据异常。');
            replayChunks.push(bytes);
            if(!started){this.player.handle({type:'response.audio.start',encoding:frame.encoding});started=true;}
            this.player.handle({type:'response.audio.data',bytes});
          }
          if(frame.done){
            if(frame.status!=='completed')throw new Error(frame.message||'语音生成失败，请重试。');
            this.player.handle({type:'response.audio.end',reason:'completed'});completed=true;
          }
          if(this.failure)throw new Error(this.failure);
        }
      }
      if(!completed||!started)throw new Error('语音连接中断，未完成播放。');
      if(key!==app.key||this.controller.signal.aborted)throw new Error('播放已停止');
      // TypeScript's DOM definitions reject Uint8Array<ArrayBufferLike> as a
      // BlobPart even though these chunks are the ordinary ArrayBuffers
      // produced by atob. Keep the bytes zero-copy and make that runtime
      // invariant explicit for the Blob constructor.
      const blobParts: BlobPart[] = replayChunks.map(chunk => chunk.buffer as ArrayBuffer);
      return URL.createObjectURL(new Blob(blobParts,{type:'audio/ogg; codecs=opus'}));
    } catch(error) {this.player.stop();throw new Error(this.failure || (error as Error).message);}
    finally {await reader.cancel().catch(()=>{});}
  }
}
