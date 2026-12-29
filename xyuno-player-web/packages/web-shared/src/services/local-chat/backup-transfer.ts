import { BackupTrace, backupIssue } from './backup-diagnostics';
import type { GatewayApi } from '../api';
import type { PlayerPlatform } from '../player-platform';

const partSize=512*1024;
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
export type BackupProgress=(message:string,percent?:number)=>void;
type Row=Record<string,any>;
export type SourceLogin={email:string,password:string};
export type AskSource=(error:string)=>Promise<SourceLogin|undefined>;

export async function transferArchive(api:GatewayApi,owner:string,file:File,current:()=>boolean,progress:BackupProgress,
  nativeUpload?:PlayerPlatform['uploadBackupPart'], foreign?:{source:string,archive:string,ask:AskSource},
  trace = new BackupTrace(owner,file.size)) {
  trace.stage='分片哈希';
  trace.channel=nativeUpload?'原生':'浏览器/WebView';
  const path='/api/v1/local-chat/backup-transfer';
  const check=()=>{ if (!current()) throw new Error('导入已取消。'); };
  const hashes=[];
  for (let start=0;start<file.size;start+=partSize) {
    check();
    progress('正在检查备份文件',Math.floor(start/file.size*100));
    const part=await file.slice(start,start+partSize).arrayBuffer();
    const hash=await crypto.subtle.digest('SHA-256',part);
    hashes.push(Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join(''));
  }
  check();
  const manifest={owner,action:'upload',size:file.size,hashes};
  async function start() {
    check();
    trace.stage=foreign?'原账号验证':'创建任务';
    trace.auth=foreign?'等待验证':'同账号';
    if (!foreign) return api.request<Row>(path,'POST',manifest);
    let message='';
    for (;;) {
      const login=await foreign.ask(message);
      if (!login || !current()) return;
      progress('正在验证原账号');
      try {
        return await api.request<Row>(path,'POST',{...manifest,source:foreign.source,archive:foreign.archive,login});
      } catch (error:any) {
        if (error.code!=='backup_login_failed') throw error;
        trace.auth='原账号验证失败';
        trace.api='backup_login_failed';
        message=error.message;
      } finally { login.password=''; }
    }
  }
  const initial=await start();
  if (!initial) return;
  let state=initial;
  const job=state.job;
  trace.job=job;
  trace.auth=foreign?'原账号通过':'同账号通过';
  let last=Date.now(),lastBytes=0;
  const idle=()=>120000-(Date.now()-last);
  const stalled=()=>Object.assign(new Error('连续 120 秒未收到传输进度，请检查网络后重试。'),{code:'backup_stalled'});
  async function request(action:string,extra:Row={}) {
    for (;;) {
      check();
      if (idle()<=0) throw stalled();
      try {
        if (action==='status') trace.polls++;
        const reply=await api.request<Row>(path,'POST',{owner,job,action,...extra},undefined,
          AbortSignal.timeout(Math.max(1,Math.min(15000,idle()))));
        if (typeof reply.issue==='string' && /^oss_(missing|denied|auth|timeout|network|unknown)$/.test(reply.issue))
          trace.oss=(reply.phase==='reading'?'读取':'确认')+' '+reply.issue;
        if (reply.phase==='uploading' && Number.isSafeInteger(reply.done)) trace.done=reply.done;
        if (['queued','reading','checking','ready'].includes(reply.phase)) trace.done=file.size;
        return reply;
      } catch (error:any) {
        trace.api=backupIssue(error);
        if (!['connection_error','invalid_response','cancelled'].includes(error?.code)) throw error;
        await wait(1500);
      }
    }
  }
  try {
    while (state.phase!=='ready') {
      check();
      if (idle()<=0) throw stalled();
      if (state.phase==='uploading') {
        trace.stage='上传分片';
        trace.batch=state.uploads.map((part:Row)=>Number(part.index)+1).join(',');
        progress('正在上传',Math.floor(100*state.done/file.size));
        const controller=new AbortController();
        const timer=setInterval(()=>{
          if (!current() || idle()<=0) controller.abort();
        },500);
        try {
          // Listening to XHR upload events would force a CORS preflight.
          // Only server-confirmed objects count, never an opaque HTTP response.
          const sent=Promise.all(state.uploads.map(async ({index,url,fields}:Row)=>{
            trace.attempts++;
            const failed=(e:unknown)=>{
              if (!controller.signal.aborted) trace.client='分片'+(Number(index)+1)+' '+(globalThis.navigator?.onLine===false?'离线':backupIssue(e));
            };
            const part=file.slice(index*partSize,(index+1)*partSize);
            if (nativeUpload) {
              await nativeUpload(url,fields,part,controller.signal).catch(failed);
              return;
            }
            const form=new FormData();
            for (const [key,value] of Object.entries(fields)) form.append(key,String(value));
            form.append('file',part,'part');
            await fetch(url,{method:'POST',body:form,mode:'no-cors',credentials:'omit',
              referrerPolicy:'no-referrer',signal:controller.signal}).catch(failed);
          }));
          // An OSS response can be lost after a successful POST. Check the
          // stored objects before the idle deadline, without stopping the POST.
          let probe:ReturnType<typeof setTimeout> | undefined;
          try {
            const finished=await Promise.race([sent.then(()=>true),new Promise<boolean>(resolve=>{
              probe=setTimeout(()=>resolve(false),Math.max(0,idle()-20000));
            })]);
            if (!finished) {
              const next=await request('status',{index:state.uploads[0].index});
              if (next.phase!=='sync' && (next.phase!=='uploading' || next.done>state.done)) {
                last=Date.now();
                lastBytes=next.done;
                state=next;
                controller.abort();
                continue;
              }
              await sent;
            }
          } finally { clearTimeout(probe); }
        } finally { clearInterval(timer); }
        trace.stage='OSS分片确认';
        const index=state.uploads[0].index;
        do {
          state=await request('status',{index});
          if (state.phase==='sync') await wait(500);
        } while (state.phase==='sync' && state.done===index*partSize);
        if (state.phase==='sync') state=await request('status');
        if (state.phase==='uploading' && state.done===lastBytes) await wait(1500);
        else { last=Date.now(); lastBytes=state.done; }
      } else {
        trace.stage=state.phase==='reading'?'OSS读取':state.phase==='queued'?'等待校验':'备份认证与校验';
        if (state.phase==='reading') progress('正在读取 OSS 备份',Math.floor(100*state.done/file.size));
        else if (state.phase==='queued') progress('上传完成，正在等待校验');
        else progress('正在校验备份');
        await wait(750);
        const next=await request('status');
        if (next.phase!==state.phase || next.done>state.done) last=Date.now();
        state=next;
      }
    }
    trace.stage='接收会话';
    let received=0;
    const pages=[];
    for (let page=0;;page++) {
      const {data,total}=await request('result',{page});
      if (!data || !Number.isSafeInteger(total)) throw new Error('备份结果不完整，请重试。');
      pages.push(data);
      received+=data.length;
      last=Date.now();
      progress('正在接收会话',Math.floor(received/total*100));
      if (received>=total) return JSON.parse(pages.join(''));
    }
  } finally {
    void api.request(path,'POST',{owner,job,action:'release'}).catch(()=>{});
  }
}
