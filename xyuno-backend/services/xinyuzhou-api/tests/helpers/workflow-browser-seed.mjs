import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';

const tenant='tenant-a', prefix='【演示】', ids={};
const groups={
    publication:[['content','核对作品文字'],['images','核对作品图片'],['result','核对发布范围']],
    generation:[['content','核对用户输入'],['images','核对图片材料'],['result','核对生成结果']],
    report:[['target','核对举报对象'],['evidence','核对举报依据']]
};
const calls=f=>(method,path,body)=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root'});
async function flow(f,source){
    const admin=calls(f),existing=(await admin('GET','workflows')).items.find(v=>v.source===source && v.tenant_id===tenant);
    if(existing?.enabled)return existing;
    const cfg={name:prefix+({publication:'作品发布审核',generation:'生成内容审核',report:'举报核实'}[source]),
        reviewers:['operator-root'],actions:source==='report'?['none','hide','suspend','hide_suspend']:source==='publication'?['publish']:['release'],
        reasons:['材料完整，已核对','材料与提交说明不一致'],
        checks:groups[source].map(([id,title])=>({id,title,description:'核对提交时保留的材料，并记录本项结果。',required:true}))};
    const item=existing||await admin('POST','workflows',{tenant_id:tenant,source,domain:source==='report'?'report':'review',config:cfg});
    return admin('POST','workflows/'+item.id+'/publish',{revision:item.revision});
}
async function generation(f,token,account_id,tag,content){
    const response=await fetch(f.reviewPeer.origin+'/internal/v1/generation-reviews',{method:'POST',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({tenant_id:tenant,source_id:'demo-'+tag,source_version:1,account_id,...content})});
    const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));ids[tag]=body.data.id;
}
async function pictures(f,token,account_id){
    const make=async color=>(await sharp({create:{width:240,height:160,channels:3,background:color}}).png().toBuffer()).toString('base64');
    const input=await f.call('POST','/api/v1/assets',{data:await make('#e8ad54')});
    const staged=await fetch(f.reviewPeer.origin+'/internal/v1/generation-assets',{method:'POST',
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
        body:JSON.stringify({account_id,data:await make('#72b5e3')})});
    const body=await staged.json();assert.equal(staged.status,200,JSON.stringify(body));
    return {input_images:[input.id],generated_images:[body.data.id]};
}
async function submitWork(f,tag,title,actor='alice'){
    const work=await f.call('POST','/api/v1/works',{kind:'character',name:prefix+title,content:{identity:'灯塔守望人',opening:'欢迎来到海岸。'}},{actor});
    const pub=await f.call('POST','/api/v1/publications',{work_id:work.id,visibility:'public'},{actor});
    ids[tag]=pub.review_id;return pub;
}
async function getOrder(f,caseId){
    const admin=calls(f),row=(await admin('GET','work-orders?limit=100')).items.find(item=>item.case_id===caseId);
    assert.ok(row,'missing work order for '+caseId);return admin('GET','work-orders/'+row.id);
}
async function confirm(f,order,limit=Infinity){
    const admin=calls(f),path='work-orders/'+order.id;
    if(order.state==='available')order=await admin('POST',path+'/claim',{revision:order.revision});
    for(const c of (order.config.checks||[]).slice(0,limit)){
        order=await admin('POST',path+'/check',{revision:order.revision,check_id:c.id});
    }
    return order;
}
async function decide(f,caseId,decision){
    let order=await getOrder(f,caseId);
    order=await confirm(f,order);
    const result=await calls(f)('POST','work-orders/'+order.id+'/decide',{revision:order.revision,...decision});
    assert.equal(result.state,'completed',result.error);
}
export async function seed(f,token){
    if(ids.seeded){console.log('This running demo has already been seeded.');return;}
    for(const source of ['generation','publication','report'])await flow(f,source);
    const {account_id}=await f.account('alice');
    const imgs=await pictures(f,token,account_id);
    await generation(f,token,account_id,'approve',{input_text:prefix+'请把暖黄改成海蓝',generated_text:prefix+'海蓝色卡',...imgs});
    await generation(f,token,account_id,'reject',{input_text:prefix+'请生成一条海边旅行建议',generated_text:prefix+'答非所问的纯文字示例'});
    await generation(f,token,account_id,'partial',{generated_text:prefix+'已确认一项，等待继续复核'});
    await confirm(f,await getOrder(f,ids.partial),1);
    await submitWork(f,'pending','等待发布的灯塔');
    await submitWork(f,'pendingReject','需驳回的草稿');
    for(const [key,title,actor] of [['upheld','举报成立示例','bob'],['dismissed','应保留的灯塔','alice']]){
        const pub=await submitWork(f,'pub-'+key,title,actor);
        await decide(f,pub.review_id,{conclusion:'approved',age_rating:'general',reason:'演示：建立已发布作品'});
        const report=await f.call('POST','/api/v1/reports',{target_type:'publication',target_id:pub.id,reason:prefix+(key==='upheld'?'请核实此作品并处置':'证据不足，请核实')},{actor:actor==='bob'?'alice':'bob'});
        ids[key]=report.id;ids[key+'Publication']=pub.id;
    }
    await generation(f,token,account_id,'alreadyRejected',{input_text:prefix+'已驳回样本，请补充输出'});
    await decide(f,ids.alreadyRejected,{conclusion:'rejected',reason:'演示：没有可发放结果'});
    await generation(f,token,account_id,'alreadyReleased',{generated_text:prefix+'审核通过，归属用户可见的文字结果'});
    await decide(f,ids.alreadyReleased,{conclusion:'approved',reason:'演示：已核实生成结果'});
    for(const [tag,title,conclusion] of [['archivedUpheld','已下架的示例作品','upheld'],['archivedDismissed','举报不成立示例作品','dismissed']]){
        const pub=await submitWork(f,'pub-'+tag,title);
        await decide(f,pub.review_id,{conclusion:'approved',age_rating:'general',reason:'演示：建立可举报作品'});
        const report=await f.call('POST','/api/v1/reports',{target_type:'publication',target_id:pub.id,reason:prefix+'存档举报样本'},{actor:'bob'});
        ids[tag]=report.id;
        await decide(f,report.id,{conclusion,action:conclusion==='upheld'?'hide':'none',reason:prefix+title});
    }
    ids.seeded=true;
    for(const key of ['pending','pendingReject','approve','reject','partial','upheld','dismissed']){
        const row=await getOrder(f,ids[key]);console.log(key,row.id,row.state);
    }
}
export async function verify(f){
    const admin=calls(f);
    for(const row of (await admin('GET','work-orders?limit=100')).items){
        const tag=Object.keys(ids).find(k=>ids[k]===row.case_id)??'additional';
        console.log(tag,row.source,row.state,row.conclusion??'-',row.action??'-');
    }
    const inbox=await f.call('GET','/api/v1/me/generated-results');
    console.log('Alice released results:',JSON.stringify(inbox.items.map(r=>({text:r.generated_text,imageCount:r.images?.length}))));
    for(const key of ['upheld','dismissed'])if(ids[key+'Publication']){
        const res=await fetch(f.base+'/api/v1/catalog/works/'+ids[key+'Publication']+'/view',{headers:{Authorization:'Bearer '+f.token('reader')}});
        console.log(key+' public access',res.status);
    }
}
