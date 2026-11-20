'use strict';
const $ = id => document.getElementById(id);
const state = {socket:null, key:'', ready:false, busy:false, binding:false, sessions:new Map(), session:null,
  current:null, audio:null, audioSegments:new Set(), urls:[], queue:[], playing:null, capability:{}, recording:false};
function uuid() {
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const h=[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
function node(tag,text,cls) {const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;}
function error(message='') {$('error').textContent=message;$('error').hidden=!message;}
function controls() {
  const blocked=!state.ready||state.busy||state.binding;
  $('message').disabled=blocked||state.recording;$('send').disabled=blocked||state.recording;
  $('new-session').disabled=blocked||state.recording;$('config').disabled=blocked||state.recording;
  $('prompt').disabled=state.busy||state.binding||state.recording;
  $('cancel').disabled=!state.busy||!!(state.capture&&!state.capture.ready);$('disconnect').disabled=!state.socket;
  $('speak').disabled=!state.capability.audio_output||state.busy;
  $('record').disabled=state.capture?.started?false:blocked||!state.canRecord||state.recording;
  $('audio-file').disabled=blocked||state.recording||!state.capability.audio_input;
  $('connect').disabled=!!state.socket;$('sk').disabled=!!state.socket;
  renderSessions();
}
async function api(path) {
  const response=await fetch(path,{headers:{Authorization:'Bearer '+state.key},cache:'no-store'});
  const data=await response.json();if(!response.ok)throw new Error(data.error?.message||`请求失败 (${response.status})`);return data;
}
function send(event) {if(state.socket?.readyState!==WebSocket.OPEN)throw new Error('连接已断开，请重新连接。');state.socket.send(JSON.stringify(event));}
function settings(type) {return {type,...($('config').value?{configuration_id:$('config').value}:{}),prompt:$('prompt').value};}
function renderSessions() {
  $('sessions').replaceChildren(...[...state.sessions.values()].map(session=>{
    const b=node('button',session.title,'secondary'+(session.id===state.session?' selected':''));
    b.disabled=!state.ready||state.busy||state.binding||state.recording;
    b.onclick=()=>{if(session.id===state.session)return;stopPlayback();state.binding=true;controls();send({type:'session.switch',conversation_id:session.id});};return b;
  }));
}
function renderMessages() {
  const messages=state.sessions.get(state.session)?.messages||[];
  $('messages').replaceChildren(...(messages.length?messages.map(m=>m.el):[node('p','会话已准备好，和我聊聊吧。','empty')]));scroll();
}
function scroll() {$('messages').scrollTop=$('messages').scrollHeight;}
function message(role,text) {
  const el=node('article',undefined,'message '+role),body=node('div',text,'body'),meta=node('div','','meta');
  el.append(node('div',role==='user'?'你':'助手','label'),body,meta);
  const record={el,body,meta,text};state.sessions.get(state.session).messages.push(record);renderMessages();return record;
}
function stopPlayback() {
  if(state.current)state.current.audioStopped=true;
  state.queue=[];if(state.playing){state.playing.pause();state.playing=null;}
  for(const segment of state.audioSegments){
    segment.stopped=true;segment.pending=[];
    if(segment.info)segment.info.textContent='播放已停止';
    if(segment.player){
      segment.player.pause();segment.player.removeAttribute('src');segment.player.load();
      // Keep completed responses manually replayable after switching sessions
      // or starting another request. Incomplete/cancelled audio is discarded.
      if(segment.ended&&!segment.failed&&segment.parts.length){
        const replay=URL.createObjectURL(audioBlob(segment));state.urls.push(replay);segment.player.src=replay;
      }
    }
    segment.parts=[];
    if(segment.url){URL.revokeObjectURL(segment.url);segment.url='';}
  }
  state.audioSegments.clear();
  document.querySelectorAll('#messages audio').forEach(a=>a.pause());$('stop-audio').disabled=true;
}
async function playNext() {
  if(state.playing||!state.queue.length)return;
  const player=state.queue.shift();state.playing=player;$('stop-audio').disabled=false;
  const next=()=>{if(state.playing===player){state.playing=null;playNext();if(!state.playing)$('stop-audio').disabled=true;}};
  player.onended=next;player.onerror=()=>{error('浏览器无法播放该音频格式。');next();};
  try{await player.play();}catch(_){if(state.playing===player&&player.getAttribute('src'))error('自动播放被浏览器阻止，请点击消息下的播放器播放。');}
}
function audioBlob(segment) {
  const encoding=segment.encoding.toLowerCase();
  if(encoding!=='opus'&&encoding!=='ogg')throw new Error('测试客户端仅播放 Opus，请检查应用音频配置。');
  return new Blob(segment.parts,{type:'audio/ogg; codecs=opus'});
}
function streamAudio(segment) {
  if(segment.stopped||segment.failed||!segment.sourceBuffer||segment.sourceBuffer.updating)return;
  try {
    if(segment.pending.length)segment.sourceBuffer.appendBuffer(segment.pending.shift());
    else if(segment.ended&&segment.mediaSource.readyState==='open')segment.mediaSource.endOfStream();
  }catch(err){failAudio(segment,err);}
}
function failAudio(segment,err) {
  if(segment.stopped||segment.failed)return;
  segment.failed=true;segment.pending=[];segment.parts=[];
  segment.info.textContent='音频播放失败';
  if(segment.player){segment.player.pause();segment.player.removeAttribute('src');segment.player.load();}
  state.queue=state.queue.filter(p=>p!==segment.player);
  if(state.playing===segment.player){state.playing=null;playNext();}
  error('流式音频播放失败：'+err.message);
}
function finishAudio(event) {
  const segment=state.audio;state.audio=null;
  if(!segment)return;
  if(event.audio_id&&event.audio_id!==segment.audio_id)throw new Error('音频段标识不匹配。');
  segment.ended=true;
  if(segment.info)segment.info.textContent=segment.stopped?'播放已停止':'音频接收完成';
  if(event.reason!=='completed'){segment.failed=true;stopPlayback();return;}
  if(segment.stopped||segment.failed)return;
  if(segment.mediaSource) {
    try {segment.ogg?.finish();streamAudio(segment);}catch(err){failAudio(segment,err);}
    return;
  }
  if(!segment.parts.length)return;
  const url=URL.createObjectURL(audioBlob(segment));state.urls.push(url);
  segment.parts=[];const player=segment.player;player.src=url;
  player.onplay=()=>{$('stop-audio').disabled=false;};
  state.queue.push(player);playNext();scroll();
}
function ebmlSize(value) {
  for(let width=1;width<=8;width++) {
    const limit=2**(7*width)-1;
    if(value<limit) {const out=new Uint8Array(width);let n=value+(2**(7*width));for(let i=width-1;i>=0;i--){out[i]=n&255;n=Math.floor(n/256);}return out;}
  }
  throw new Error('WebM 元素过大');
}
function ebmlUInt(value) {
  let width=1;while(value>=256**width)width++;const out=new Uint8Array(width);let n=value;
  for(let i=width-1;i>=0;i--){out[i]=n&255;n=Math.floor(n/256);}return out;
}
function ebmlFloat(value) {const out=new Uint8Array(8);new DataView(out.buffer).setFloat64(0,value,false);return out;}
function ebmlElement(id,payload) {
  const out=new Uint8Array(id.length+ebmlSize(payload.length).length+payload.length),size=ebmlSize(payload.length);
  out.set(id,0);out.set(size,id.length);out.set(payload,id.length+size.length);return out;
}
function ebmlText(id,text) {return ebmlElement(id,new TextEncoder().encode(text));}
function joinBytes(parts) {const total=parts.reduce((sum,p)=>sum+p.length,0),out=new Uint8Array(total);let at=0;for(const part of parts){out.set(part,at);at+=part.length;}return out;}
function makeWebmInit(head) {
  const preSkip=new DataView(head.buffer,head.byteOffset,head.byteLength).getUint16(10,true);
  const ebml=ebmlElement([0x1a,0x45,0xdf,0xa3],joinBytes([
    ebmlElement([0x42,0x86],ebmlUInt(1)),ebmlElement([0x42,0xf7],ebmlUInt(1)),
    ebmlElement([0x42,0xf2],ebmlUInt(4)),ebmlElement([0x42,0xf3],ebmlUInt(8)),
    ebmlText([0x42,0x82],'webm'),ebmlElement([0x42,0x87],ebmlUInt(4)),ebmlElement([0x42,0x85],ebmlUInt(2))
  ]));
  const info=ebmlElement([0x15,0x49,0xa9,0x66],joinBytes([
    ebmlElement([0x2a,0xd7,0xb1],ebmlUInt(1000000)),ebmlText([0x4d,0x80],'xban'),ebmlText([0x57,0x41],'xban')
  ]));
  const track=ebmlElement([0xae],joinBytes([
    ebmlElement([0xd7],ebmlUInt(1)),ebmlElement([0x73,0xc5],ebmlUInt(1)),ebmlText([0x86],'A_OPUS'),
    ebmlElement([0x63,0xa2],head),ebmlElement([0x83],ebmlUInt(2)),ebmlElement([0x9c],ebmlUInt(0)),
    ebmlElement([0x56,0xaa],ebmlUInt(Math.round(preSkip/48000*1e9))),
    ebmlElement([0x56,0xbb],ebmlUInt(80000000)),
    ebmlElement([0xe1],joinBytes([ebmlElement([0xb5],ebmlFloat(48000)),ebmlElement([0x9f],ebmlUInt(head[9]))]))
  ]));
  const tracks=ebmlElement([0x16,0x54,0xae,0x6b],track);
  // An unknown-size Segment permits clusters to be appended for the lifetime
  // of the MediaSource without waiting for the complete response.
  const unknown=new Uint8Array([1,255,255,255,255,255,255,255]);
  return joinBytes([ebml,new Uint8Array([0x18,0x53,0x80,0x67]),unknown,info,tracks]);
}
function opusDurationMs(packet) {
  if(!packet.length)return 20;const config=packet[0]>>3,code=packet[0]&3;
  // RFC 6716: SILK 0–11, hybrid 12–15, CELT 16–31.
  const frameMs=config<12?[10,20,40,60][config%4]:config<16?[10,20][config%2]:[2.5,5,10,20][config%4];
  const count=code===0?1:code===1||code===2?2:(packet.length>1?packet[1]&63:1);return frameMs*count;
}
function createOggTransmuxer() {
  let pending=new Uint8Array(0),packetParts=[],packetBytes=0,granuleMs=0,seenHead=false,seenTags=false,serial=null,sequence=0,eos=false;
  const append=(a,b)=>{const out=new Uint8Array(a.length+b.length);out.set(a);out.set(b,a.length);return out;};
  return {push(input) {
    pending=append(pending,new Uint8Array(input));const output=[];
    while(pending.length>=27) {
      if(pending[0]!==0x4f||pending[1]!==0x67||pending[2]!==0x67||pending[3]!==0x53)throw new Error('无效的 Ogg/Opus 页面');
      if(pending[4]!==0)throw new Error('不支持的 Ogg 音频流');
      const segments=pending[26],header=27+segments;if(pending.length<header)break;let body=0;for(let i=0;i<segments;i++)body+=pending[27+i];
      if(pending.length<header+body)break;let at=header;
      const view=new DataView(pending.buffer,pending.byteOffset,pending.byteLength),pageSerial=view.getUint32(14,true),seq=view.getUint32(18,true);
      // Upstream concatenates independently encoded sentences inside ONE
      // audio.start/end pair, reusing serial 0 and sometimes omitting EOS.
      // A complete BOS/OpusHead at sequence 0 is the explicit new-chain boundary;
      // keep the WebM timeline continuous, but reset Ogg header/packet state.
      if(serial!==null&&(pending[5]&2)){
        if(seq!==0||packetParts.length||!seenTags||new TextDecoder().decode(pending.slice(header,header+8))!=='OpusHead')throw new Error('Ogg 分段边界不完整');
        serial=null;sequence=0;seenHead=false;seenTags=false;eos=false;
      }
      if(eos)throw new Error('Ogg 结束页后缺少新起始页');
      if(serial===null){serial=pageSerial;sequence=seq;if(!(pending[5]&2)||seq!==0)throw new Error('Ogg 音频缺少起始页');}
      if(serial!==pageSerial||seq!==sequence++||!!(pending[5]&1)!==!!packetParts.length)throw new Error('Ogg 页面顺序不正确');
      for(let i=0;i<segments;i++){const length=pending[27+i];if(length)packetParts.push(pending.slice(at,at+length));packetBytes+=length;at+=length;
        if(packetBytes>65536)throw new Error('Opus 包过大');
        if(length<255){const packet=joinBytes(packetParts);packetParts=[];
          packetBytes=0;
          if(!seenHead){if(packet.length!==19||new TextDecoder().decode(packet.slice(0,8))!=='OpusHead'||packet[8]!==1||![1,2].includes(packet[9])||packet[18]!==0)throw new Error('不支持的 OpusHead');seenHead=true;output.push(makeWebmInit(packet));}
          else if(!seenTags){if(new TextDecoder().decode(packet.slice(0,8))!=='OpusTags')throw new Error('Ogg 音频缺少 OpusTags');seenTags=true;}
          else {const block=ebmlElement([0xa3],joinBytes([new Uint8Array([0x81,0,0,0x80]),packet]));
            const cluster=ebmlElement([0x1f,0x43,0xb6,0x75],joinBytes([ebmlElement([0xe7],ebmlUInt(Math.round(granuleMs))),block]));output.push(cluster);granuleMs+=opusDurationMs(packet);}
        }
      }
      eos=!!(pending[5]&4);pending=pending.slice(header+body);
    }
    return output;
  },finish(){if(pending.length||packetParts.length||!seenTags)throw new Error('音频段不完整');}};
}
function startAudio(event) {
  if(state.audio)throw new Error('音频段重叠。');
  if(!['opus','ogg'].includes((event.encoding||'').toLowerCase()))throw new Error('客户端只支持 Ogg/Opus 音频。');
  const segment={...event,parts:[],pending:[],bytes:0,ended:false,failed:false,stopped:!!state.current.audioStopped,mediaSource:null,sourceBuffer:null,player:null,url:''};
  state.audio=segment;
  if(segment.stopped)return;
  state.audioSegments.add(segment);
  const player=document.createElement('audio');segment.player=player;player.controls=true;player.preload='auto';
  const started=state.current.started;segment.info=node('p','音频接收中 · 准备流式播放','hint');
  player.addEventListener('playing',()=>{
    if(!segment.stopped){segment.info.textContent=segment.ended?'音频接收完成 · 正在播放':'音频接收中 · 正在播放';
      if(!player.dataset.firstPlaybackMs)player.dataset.firstPlaybackMs=String(Math.round(performance.now()-started));}
  });
  state.current.reply.el.append(segment.info,player);scroll();
  const oggMime='audio/ogg; codecs="opus"',webmMime='audio/webm; codecs="opus"';
  const mime=window.MediaSource?(MediaSource.isTypeSupported(webmMime)?webmMime:MediaSource.isTypeSupported(oggMime)?oggMime:''):'';
  if(!mime){error('此浏览器不支持流式 Opus 播放，将在音频结束后播放。建议使用新版 Chrome 或 Edge。');return;}
  const mediaSource=new MediaSource();segment.mediaSource=mediaSource;
  segment.ogg=mime===webmMime?createOggTransmuxer():null;
  segment.url=URL.createObjectURL(mediaSource);state.urls.push(segment.url);player.src=segment.url;
  mediaSource.addEventListener('sourceopen',()=>{
    if(segment.stopped||segment.failed||segment.sourceBuffer)return;
    try {
      segment.sourceBuffer=mediaSource.addSourceBuffer(mime);
      segment.sourceBuffer.mode='segments';
      segment.sourceBuffer.addEventListener('updateend',()=>streamAudio(segment));
      segment.sourceBuffer.addEventListener('error',()=>failAudio(segment,new Error('浏览器拒绝音频数据')));
      streamAudio(segment);
    }catch(err){failAudio(segment,err);}
  },{once:true});
  player.onplay=()=>{$('stop-audio').disabled=false;};
  state.queue.push(player);playNext();
}
function appendAudio(bytes) {
  const segment=state.audio;if(!segment)return;
  segment.bytes+=bytes.byteLength;
  if(segment.bytes>24*1024*1024)throw new Error('音频过大，已断开连接。');
  if(segment.stopped||segment.failed)return;
  segment.parts.push(bytes);
  if(segment.mediaSource) {
    try {
      const chunks=segment.ogg?segment.ogg.push(bytes):[new Uint8Array(bytes)];
      if(chunks.length)segment.pending.push(joinBytes(chunks));
      streamAudio(segment);
    }catch(err){failAudio(segment,err);}
  }
}
function received(event) {
  if(event.type==='session.ready') {
    state.ready=true;state.binding=false;state.session=event.conversation_id;
    if(!state.sessions.has(state.session))state.sessions.set(state.session,{id:state.session,title:'会话 '+(state.sessions.size+1),messages:[]});
    $('config').value=event.configuration_id;$('prompt').value=event.prompt||'';
    $('session-info').textContent=event.conversation_id;$('status').textContent='已连接';$('sk').value='';renderMessages();controls();return;
  }
  if(event.type==='error') {
    error((event.error?.message||'请求失败')+(event.error?.code?' · '+event.error.code:''));
    if(state.binding){state.binding=false;if(!state.ready){disconnect();return;}}
    if(state.current&&(!event.request_id||event.request_id===state.current.id))endRequest('失败');
    controls();return;
  }
  if(!state.current||event.request_id!==state.current.id)return;
  const current=state.current;
  if(event.type==='input.audio.ready') {uploadReady();}
  else if(event.type==='input.transcript.final') {
    current.user.text=event.text;current.user.body.textContent=event.text;current.user.meta.textContent='语音识别';
    const session=state.sessions.get(state.session);if(session.messages.length===2)session.title=event.text.slice(0,24);renderSessions();scroll();
  } else if(event.type==='response.text.delta') {
    if(current.first===null){current.first=performance.now();$('timing').textContent='首文本 '+((current.first-current.started)/1000).toFixed(2)+' 秒';}
    current.reply.text+=event.text||'';current.reply.body.textContent=current.reply.text;scroll();
  } else if(event.type==='response.text.final') {current.reply.text=event.text;current.reply.body.textContent=event.text;scroll();}
  else if(event.type==='response.audio.start')startAudio(event);
  else if(event.type==='response.audio.end')finishAudio(event);
  else if(event.type==='response.done') {
    if(event.status!=='completed')error(event.status==='cancelled'?'本轮已停止，未写入正常会话历史。':(event.error?.message||'本轮未完成。')+(event.error?.code?' · '+event.error.code:''));
    endRequest(event.status==='completed'?'完成':event.status==='cancelled'?'已停止':'失败');
  }
}
function endRequest(label) {
  if(label!=='完成')stopPlayback();
  stopRecording(false);
  if(state.current){const c=state.current;c.reply.meta.textContent=`${label} · ${((performance.now()-c.started)/1000).toFixed(2)} 秒 · ${c.id}`;if(!c.reply.text)c.reply.body.textContent=label;}
  state.current=null;state.audio=null;state.busy=false;$('status').textContent=state.ready?'已连接':'未连接';controls();
}
function disconnect() {
  state.ready=false;state.binding=false;stopRecording();stopPlayback();
  const socket=state.socket;state.socket=null;if(socket)socket.close();
  if(state.current)endRequest('连接断开，结果待确认');state.key='';state.capability={};state.canRecord=false;
  $('status').textContent='未连接';controls();
}
function clearSessions() {for(const url of state.urls)URL.revokeObjectURL(url);state.urls=[];state.sessions.clear();state.session=null;renderMessages();}
$('connect-form').onsubmit=async e=>{
  e.preventDefault();error();state.key=$('sk').value.trim();if(!state.key)return;
  $('connect').disabled=true;$('status').textContent='正在连接…';
  try {
    const [capability,configs]=await Promise.all([api('/gateway/v1/capabilities'),api('/gateway/v1/configurations')]);
    state.capability=capability;clearSessions();
    $('config').replaceChildren(...configs.data.map(c=>{const o=node('option',c.voice||'应用默认');o.value=c.id;o.disabled=!c.available;return o;}));
    if(configs.default)$('config').value=configs.default;
    if(!$('config').selectedOptions.length||$('config').selectedOptions[0].disabled){const enabled=[...$('config').options].find(o=>!o.disabled);if(enabled)$('config').value=enabled.value;}
    $('speak').checked=!!capability.audio_output;setupRecording();
    const socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/gateway/v1/ws','lingxin.gateway.v1');
    state.socket=socket;state.binding=true;socket.binaryType='arraybuffer';controls();
    socket.onopen=()=>send({...settings('session.start'),api_key:state.key});
    socket.onmessage=e=>{
      if(state.socket!==socket)return;
      try {
        if(e.data instanceof ArrayBuffer){if(!state.audio)throw new Error('收到没有音频段标识的语音数据。');appendAudio(e.data);}
        else received(JSON.parse(e.data));
      }catch(err){error(err.message);disconnect();}
    };
    socket.onerror=()=>{if(state.socket===socket)error('WebSocket 连接失败，请检查网关地址和 SK。');};
    socket.onclose=()=>{if(state.socket===socket){error('连接已关闭，请重新连接。');disconnect();}};
  }catch(err){error(err.message);disconnect();}
};
$('disconnect').onclick=disconnect;
$('new-session').onclick=()=>{error();stopPlayback();state.binding=true;controls();send(settings('session.switch'));};
$('send-form').onsubmit=e=>{
  e.preventDefault();const text=$('message').value.trim();if(!text||state.busy||!state.ready||state.binding)return;
  error();stopPlayback();const id=uuid();message('user',text);const reply=message('assistant','');
  const session=state.sessions.get(state.session);if(session.messages.length===2)session.title=text.slice(0,24);
  state.current={id,reply,started:performance.now(),first:null};state.busy=true;controls();$('status').textContent='正在回复…';
  try{send({type:'text.submit',request_id:id,text,response_modalities:$('speak').checked?'text_audio':'text'});$('message').value='';}
  catch(err){error(err.message);endRequest('未发送');}
};
$('message').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('send-form').requestSubmit();}};
$('cancel').onclick=()=>{if(!state.current)return;stopRecording(false);stopPlayback();send({type:'response.cancel',request_id:state.current.id});$('cancel').disabled=true;$('status').textContent='正在停止…';};
$('stop-audio').onclick=stopPlayback;
function setupRecording() {
  state.canRecord=!!state.capability.audio_input&&window.isSecureContext&&!!window.Recorder?.isRecordingSupported();
  $('voice-hint').textContent=!state.capability.audio_input?'当前后端未开放语音输入。':state.canRecord?
    '客户端编码 Opus 上传，客户端解码 Opus 播放。点击开始说话，再点击结束并发送，最多 30 秒。':
    '录音上传可直接使用。麦克风需要 HTTPS / localhost；局域网测试可在 Chrome 或 Edge 的 flags 中将本页 origin 加入 “Insecure origins treated as secure”，重启浏览器后使用。';
}
function beginVoice() {
  const id=uuid(),user=message('user','正在等待语音输入…'),reply=message('assistant','');
  state.current={id,user,reply,started:performance.now(),first:null};state.busy=true;controls();
  send({type:'audio.start',request_id:id,turn_detection:'manual',response_modalities:$('speak').checked?'text_audio':'text'});
}
function sendSamples(buffer) {
  const capture=state.capture;if(!capture||capture.finishing||!state.current)return;
  if(capture.bytes+buffer.byteLength>262144){error('录音超过 256KB，请缩短录音。');$('cancel').click();return;}
  if(state.socket.bufferedAmount>256*1024){error('网络发送过慢，已停止录音。');$('cancel').click();return;}
  state.socket.send(buffer);capture.bytes+=buffer.byteLength;
  const seconds=capture.recorder?capture.recorder.encodedSamplePosition/48000:0;
  $('record-status').textContent=(seconds?seconds.toFixed(1)+' 秒 · ':'')+(capture.bytes/1024).toFixed(1)+' KB';
}
function uploadReady() {
  const capture=state.capture;if(!capture)return;
  capture.ready=true;controls();
  if(capture.file) {
    // Keep the gateway's 64 KiB WebSocket frame limit and browser backpressure.
    (async()=>{
      for(let at=0;at<capture.file.byteLength;at+=16384) {
        while(state.socket?.bufferedAmount>65536&&state.capture===capture)await new Promise(r=>setTimeout(r,20));
        if(state.capture!==capture)return;
        state.socket.send(capture.file.slice(at,at+16384));capture.bytes+=Math.min(16384,capture.file.byteLength-at);
      }
      stopRecording(true);
    })().catch(err=>{error(err.message);disconnect();});
  } else {
    capture.recorder.start().then(()=>{
      if(state.capture!==capture){releaseCapture(capture);return;}
      capture.started=true;capture.timer=setTimeout(()=>stopRecording(true),29000);
      $('record').textContent='结束并发送';$('status').textContent='正在录音…';controls();
    }).catch(err=>{error('无法启动录音：'+err.message);$('cancel').click();});
  }
}
function releaseCapture(capture) {
  if(!capture)return;clearTimeout(capture.timer);capture.stream?.getTracks().forEach(t=>t.stop());
  capture.source?.disconnect();capture.recorder?.close().catch(()=>{});capture.worker?.terminate();if(capture.context)capture.context.close().catch(()=>{});
}
function finishCapture(capture,commit) {
  if(state.capture!==capture)return;state.capture=null;state.recording=false;releaseCapture(capture);
  $('record').textContent='开始说话';$('record-status').textContent='';
  if(commit&&state.current){state.current.started=performance.now();state.current.user.body.textContent='正在识别语音…';send({type:'audio.commit',request_id:state.current.id});$('status').textContent='正在识别与回复…';}
  controls();
}
function stopRecording(commit=false) {
  const capture=state.capture;if(!capture){state.recording=false;return;}
  if(commit&&capture.recorder&&capture.started&&!capture.flushing){capture.flushing=true;capture.recorder.stop().catch(err=>{error(err.message);finishCapture(capture,false);});return;}
  if(commit&&capture.flushing)return;
  finishCapture(capture,commit);
}
$('record').onclick=async()=>{
  if(state.capture?.started){stopRecording(true);return;}
  if(!state.canRecord||state.busy||state.recording)return;
  error();stopPlayback();state.recording=true;const capture={bytes:0};state.capture=capture;controls();
  try {
    const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false});
    if(state.capture!==capture){stream.getTracks().forEach(t=>t.stop());return;}capture.stream=stream;
    capture.context=new AudioContext();await capture.context.resume();
    capture.source=capture.context.createMediaStreamSource(stream);
    capture.recorder=new Recorder({...opusConfig,sourceNode:capture.source,streamPages:true,encoderPath:'/client/vendor/encoderWorker.min.js'});
    await capture.recorder.initialize;
    if(state.capture!==capture){releaseCapture(capture);return;}
    capture.recorder.ondataavailable=page=>{if(state.capture===capture)sendSamples(page);};
    capture.recorder.onstop=()=>finishCapture(capture,true);
    beginVoice();
  }catch(err){stopRecording(false);error('无法启动录音：'+err.message);controls();}
};
$('audio-file').onchange=async()=>{
  const file=$('audio-file').files[0];$('audio-file').value='';if(!file||state.busy||!state.ready)return;
  error();stopPlayback();const capture={bytes:0};state.capture=capture;state.recording=true;controls();
  let decoder;
  try {
    if(file.size>10*1024*1024)throw new Error('录音文件不能超过 10MB。');
    decoder=new AudioContext();const decoded=await decoder.decodeAudioData(await file.arrayBuffer());
    if(decoded.duration>30||decoded.duration<0.1)throw new Error('请选择 0.1～30 秒的录音。');
    const offline=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000),source=offline.createBufferSource();
    source.buffer=decoded;source.connect(offline.destination);source.start();const rendered=await offline.startRendering();
    if(state.capture!==capture)return;
    capture.file=await encodeOpus(rendered.getChannelData(0),capture);
    if(state.capture!==capture)return;
    beginVoice();
  }catch(err){stopRecording(false);error(err.message);controls();}finally{if(decoder)decoder.close().catch(()=>{});}
};
const opusConfig={numberOfChannels:1,encoderSampleRate:16000,originalSampleRateOverride:16000,
  encoderApplication:2048,encoderBitRate:32000,encoderFrameSize:20,maxFramesPerPage:10};
function encodeOpus(samples,capture) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker('/client/vendor/encoderWorker.min.js');capture.worker=worker;
    const pages=[];const timer=setTimeout(()=>{worker.terminate();reject(new Error('客户端 Opus 编码超时。'));},15000);
    worker.onerror=()=>{clearTimeout(timer);worker.terminate();reject(new Error('客户端 Opus 编码失败。'));};
    worker.onmessage=async e=>{
      const data=e.data;
      if(data.message==='ready') {
        worker.postMessage({command:'getHeaderPages'});
        for(let i=0;i<samples.length;i+=4096)worker.postMessage({command:'encode',buffers:[samples.slice(i,i+4096)]});
        worker.postMessage({command:'done'});
      } else if(data.message==='page')pages.push(data.page);
      else if(data.message==='done'){clearTimeout(timer);worker.terminate();resolve(await new Blob(pages).arrayBuffer());}
    };
    worker.postMessage({command:'init',...opusConfig,originalSampleRate:16000});
  });
}
window.addEventListener('pagehide',()=>{disconnect();for(const url of state.urls)URL.revokeObjectURL(url);});
function receivePrefilledKey() {
  const params=new URLSearchParams(location.hash.slice(1));
  const launch=params.get('launch'),origin=params.get('from'),opener=window.opener;
  if(!launch||!origin||!opener)return;
  history.replaceState(null,'',location.pathname+location.search);
  let source;
  try{source=new URL(origin);if(!['http:','https:'].includes(source.protocol)||source.origin!==origin)return;}catch(_){return;}
  const stop=()=>{clearTimeout(timer);window.removeEventListener('message',receive);window.opener=null;};
  const receive=event=>{
    if(event.source!==opener||event.origin!==origin||event.data?.type!=='lingxin.client.prefill'||event.data.launch!==launch)return;
    const key=event.data.sk;
    if(typeof key!=='string'||!key.startsWith('sk-')||key.length<40||key.length>256||state.socket)return;
    $('sk').value=key;$('status').textContent='SK 已填入，请点击连接';$('connect').focus();
    opener.postMessage({type:'lingxin.client.filled',launch},origin);stop();
  };
  const timer=setTimeout(stop,30000);
  window.addEventListener('message',receive);
  opener.postMessage({type:'lingxin.client.ready',launch},origin);
}
controls();
receivePrefilledKey();
