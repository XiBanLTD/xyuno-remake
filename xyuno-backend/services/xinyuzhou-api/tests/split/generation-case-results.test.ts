import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { generationArchiveReader } from "../../src/infrastructure/case-delivery/generation-results.js";
import { generationCaseResultsPath } from "../../src/shared/generation-case-results.js";
import { GenerationReviews } from "../../src/business/product/generation-reviews.js";

const a="gen_"+"a".repeat(64), b="gen_"+"b".repeat(64), c="gen_"+"c".repeat(64);
const token="a".repeat(32);
const result=(id:string)=>({
  domain:"review",case_id:id,attempt_id:id,
  work_order:{state:"completed",conclusion:"approved"},result_confirmed:true,
});

async function mock(t:TestContext,batch:()=>{status:number;body?:unknown}) {
  const calls:{method?:string;path?:string;body?:unknown}[]=[];
  const server=createServer(async (req,res)=>{
    assert.equal(req.headers.authorization,"Bearer "+token);
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const content=Buffer.concat(chunks).toString();
    calls.push({method:req.method,path:req.url,body:content?JSON.parse(content):undefined});
    const response=req.method==="POST"?batch():{status:200,body:{code:"ok",data:result(a)}};
    res.writeHead(response.status,response.body===undefined?{}:{"Content-Type":"application/json"});
    res.end(response.body===undefined?undefined:JSON.stringify(response.body));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>new Promise<void>(resolve=>{server.close(()=>resolve()); server.closeAllConnections();}));
  const address=server.address();
  assert.ok(address && typeof address==="object");
  return {read:generationArchiveReader({origin:"http://127.0.0.1:"+address.port,token}),calls};
}

test("batch results validate tenant, per-item identity and decisions without falling back for missing entries",async t=>{
  const {read,calls}=await mock(t,()=>({status:200,body:{code:"ok",data:{tenant_id:"tenant-a",items:[
    {id:a,result:result(a)},{id:b,result:{...result(b),attempt_id:a}},
  ]}}}));
  assert.deepEqual(await read("tenant-a",[a,b,c]),new Map([[a,{decision:{status:"approved"},execution:"applied"}]]));
  assert.deepEqual(calls,[{method:"POST",path:generationCaseResultsPath,body:{tenant_id:"tenant-a",ids:[a,b,c]}}]);
  assert.equal((await read("tenant-b",[a])).size,0);
  assert.equal(calls.length,2);
});

test("legacy batch compatibility is restricted to missing route responses",async t=>{
  const cases=[
    {status:404, fallback:true},
    {status:404,body:{code:"not_found",data:null,message:"接口不存在。"},fallback:true},
    {status:404,body:{code:"case_not_found"},fallback:false},
    {status:403,body:{code:"api_not_authorized"},fallback:false},
    {status:401,body:{code:"unauthorized"},fallback:false},
    {status:400,body:{code:"invalid_field"},fallback:false},
    {status:200,body:{code:"ok",data:{tenant_id:"tenant-a",items:[{id:a,result:null}]}},fallback:false},
  ];
  for(const {fallback,...response} of cases) {
    const {read,calls}=await mock(t,()=>response);
    const value=await read("tenant-a",[a]);
    assert.equal(calls.length,fallback?2:1);
    if(fallback) {
      assert.deepEqual(value.get(a),{decision:{status:"approved"},execution:"applied"});
      assert.equal(calls[1].path,"/internal/v1/case-results/review/"+a+"?attempt_id="+a+"&tenant_id=tenant-a");
    } else if(response.status===200) assert.equal(value.get(a),null);
    else assert.equal(value.size,0);
  }
});

test("concurrent lookups coalesce before reading within each tenant and never reuse an earlier result",async ()=>{
  const storeCalls:{tenant:string;ids:string[]}[]=[];
  const archiveCalls:{tenant:string;ids:string[]}[]=[];
  const reviews=new GenerationReviews({
    async transaction(){throw Error("read only");},
    async delivered(){return [];},
    async lookup(tenant,ids){
      storeCalls.push({tenant,ids});
      return tenant==="tenant-a"?ids.map(id=>({
        id,status:"pending",source_id:id,source_version:1,decided_at:null,
        material:{input_text:null,input_images:[],generated_text:null,generated_images:[]},
      })):[];
    },
  },undefined,async (tenant,ids)=>{
    archiveCalls.push({tenant,ids});
    return new Map(ids.filter(id=>id!==b).map(id=>[id,null]));
  });
  const [first,second,other]=await Promise.all([
    reviews.lookup("tenant-a",[a]),
    reviews.lookup("tenant-a",[b,a]),
    reviews.lookup("tenant-b",[a]),
  ]);
  assert.deepEqual(storeCalls,[{tenant:"tenant-a",ids:[a,b]},{tenant:"tenant-b",ids:[a]}]);
  assert.deepEqual(archiveCalls,[{tenant:"tenant-a",ids:[a,b]}]);
  assert.deepEqual(first.items.map(row=>row.id),[a]);
  assert.deepEqual(first.errors,[]);
  assert.deepEqual(second.items.map(row=>row.id),[a,b]);
  assert.deepEqual(second.errors,[{id:b,code:"lookup_unavailable"}]);
  assert.deepEqual(other,{items:[],errors:[{id:a,code:"not_found"}]});
  const ids=Array.from({length:100},(_,i)=>"gen_"+i.toString(16).padStart(64,"0"));
  await Promise.all([reviews.lookup("tenant-a",ids),reviews.lookup("tenant-a",[c])]);
  assert.deepEqual(storeCalls.slice(2),[{tenant:"tenant-a",ids},{tenant:"tenant-a",ids:[c]}]);
  assert.deepEqual(archiveCalls.slice(1),[{tenant:"tenant-a",ids},{tenant:"tenant-a",ids:[c]}]);
  await reviews.lookup("tenant-a",[a]);
  assert.deepEqual(storeCalls.at(-1),{tenant:"tenant-a",ids:[a]});
  assert.deepEqual(archiveCalls.at(-1),{tenant:"tenant-a",ids:[a]});
});
