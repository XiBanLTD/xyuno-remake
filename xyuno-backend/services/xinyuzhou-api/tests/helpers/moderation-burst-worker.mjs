import {Agent,request as httpRequest} from 'node:http';
import {parentPort,workerData} from 'node:worker_threads';
import assert from 'node:assert/strict';

const {url,nodeTokens,pool,clients,coldRounds=1}=workerData;
const destination=new URL(url);
assert.equal(destination.protocol,'http:');
assert.equal(destination.hostname,'127.0.0.1');

function lookup(id,index,agent,measurement) {
    const body=JSON.stringify({ids:[id]});
    return new Promise((resolve,reject)=>{
        const request=httpRequest(destination,{method:'POST',agent,headers:{
            authorization:'Bearer '+nodeTokens[index%nodeTokens.length],
            'content-type':'application/json','content-length':Buffer.byteLength(body),
            ...(measurement && {'x-c12-burst-request':measurement}),
        }},response=>{
            const chunks=[];
            response.on('data',chunk=>chunks.push(chunk));
            response.on('error',reject);
            response.on('end',()=>{
                try {
                    resolve({status:response.statusCode,body:JSON.parse(Buffer.concat(chunks)),reusedSocket:request.reusedSocket});
                } catch(error) { reject(error); }
            });
        });
        request.on('error',reject);
        request.setTimeout(15000,()=>request.destroy(new Error('lookup_timeout')));
        request.end(body);
    });
}

async function burst(tag,warm) {
    const agents=Array.from({length:clients},()=>new Agent({keepAlive:true,maxSockets:1}));
    try {
        if(warm) {
            // Establish each socket before measuring, without sending the measured requests until all are ready.
            for(let offset=0;offset<clients;offset+=40) {
                const ready=await Promise.all(agents.slice(offset,offset+40).map((agent,index)=>lookup(pool[0],offset+index,agent)));
                assert.ok(ready.every(reply=>reply.status===200 && reply.body.data.items[0]?.id===pool[0]));
            }
        }
        const errors={};
        let succeeded=0,reusedSockets=0,maximumScheduleLagMs=0;
        const start=performance.now();
        const latency=await Promise.all(agents.map(async (agent,index)=>{
            const id=pool[index%pool.length];
            const began=performance.now();
            maximumScheduleLagMs=Math.max(maximumScheduleLagMs,began-start);
            let error;
            try {
                const reply=await lookup(id,index,agent,`${tag}:${index}`);
                if(reply.reusedSocket) reusedSockets++;
                if(reply.status!==200) error=reply.body.code??String(reply.status);
                else if(reply.body.data.errors.length) error=reply.body.data.errors[0].code;
                else if(reply.body.data.items.length!==1 || reply.body.data.items[0].id!==id ||
                    reply.body.data.items[0].attempt_id!==id) error='lookup_identity_mismatch';
            } catch(cause) {
                error=cause.cause?.code??cause.code??cause.message;
            }
            if(error) errors[error]=(errors[error]??0)+1;
            else succeeded++;
            return performance.now()-began;
        }));
        return {tag,succeeded,reusedSockets,errors,latency,maximumScheduleLagMs,elapsed:performance.now()-start};
    } finally {
        for(const agent of agents) agent.destroy();
    }
}

const rounds=[];
for(let round=0;round<coldRounds;round++) {
    rounds.push(await burst(round===0?'cold-burst':`cold-burst-${round+1}`,false));
}
rounds.push(await burst('burst',true));
parentPort.postMessage(rounds);
