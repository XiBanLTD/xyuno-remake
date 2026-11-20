import assert from 'node:assert/strict';
export function voiceUpstream(token){
 const calls=[],registrations=new Map(),jobs=new Map(),bindings=new Map(),cancelled=[];
 const reply=(res,value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
 const handler=async(req,res)=>{
  if(req.url==='/gateway/v1/configurations'){
   reply(res,{default:'test',data:[{id:'test',available:true,application_characters:0,voice:'preset-voice',label:'默认测试音色',preset:true}]});return true;
  }
  if(req.url!=='/api/internal/business-voices')return false;
  assert.equal(req.headers.authorization,'Bearer '+token);let raw='';for await(const chunk of req)raw+=chunk;
  const {api_key:owner,request}=JSON.parse(raw);calls.push({owner,request});const {action,id,voice_id,operation_id}=request;
  const owned=(map,key)=>{const row=map.get(key);return row?.owner===owner?row:undefined;};
  if(action==='list'){reply(res,{cloning_enabled:true,registration_available:true,models:['clone-fixture'],registrations:[...registrations.values()].filter(x=>x.owner===owner).map(({owner,...x})=>x),configurations:[]});return true;}
  if(action==='registration'){
   if(!registrations.has(operation_id))registrations.set(operation_id,{owner,id:operation_id,name:request.name,voice_code:'voice-'+operation_id,state:'completed',has_binding:false});
   const row=owned(registrations,operation_id);reply(res,row?{id:row.id,status:'completed',voice_code:row.voice_code}:{error:{message:'无权访问'}},row?200:404);return true;
  }
  if(['preview','tts'].includes(action)){
   if(!jobs.has(operation_id))jobs.set(operation_id,{owner,id:operation_id,status:'completed',voice_id,text:request.text});
   const row=owned(jobs,operation_id);reply(res,row?{id:row.id,status:row.status}:{error:{message:'无权访问'}},row?200:404);return true;
  }
  if(action==='status'||action==='audio'||action==='stream'||action==='cancel'){
   const row=owned(jobs,id)||owned(registrations,id);if(!row){reply(res,{error:{message:'任务不存在'}},404);return true;}
   if(action==='cancel'){row.status='cancelled';cancelled.push(id);reply(res,{id,status:'cancelled'});}
   else if(action==='audio')reply(res,{id,mime:'audio/ogg',data:Buffer.from('fixture-audio').toString('base64')});
   else if(action==='stream')reply(res,request.offset?{id,offset:2,data:'',done:!row.hold,status:row.hold?'running':'completed'}:{id,offset:1,data:'YQ==',done:false,status:'running'});
   else reply(res,{id,status:row.status||'completed',voice_code:row.voice_code});return true;
  }
  const registration=[...registrations.values()].find(x=>x.voice_code===voice_id);
  if(voice_id!=='preset-voice'&&registration?.owner!==owner){reply(res,{error:{message:'音色不存在'}},404);return true;}
  const key=owner+':'+voice_id;
  if(action==='binding'){bindings.set(key,true);reply(res,{voice_id,bound:true,operation_id});}
  else if(action==='unbinding'){bindings.delete(key);reply(res,{voice_id,bound:false,operation_id});}
  else if(action==='binding_status')reply(res,{voice_id,bound:bindings.has(key)});
  else if(action==='prepare')reply(res,{voice_id,prepared:true});
  else if(action==='deletion'){if(registration)registrations.delete(registration.id);reply(res,{voice_id,deleted:true,operation_id});}
  else reply(res,{error:{message:'未建模的音色操作'}},400);
  return true;
 };
 return{handler,calls,registrations,jobs,bindings,cancelled};
}
