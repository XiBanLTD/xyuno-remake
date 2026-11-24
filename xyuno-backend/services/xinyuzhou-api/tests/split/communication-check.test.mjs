import test from 'node:test';
import assert from 'node:assert/strict';
import {adminListener} from '../../src/api/review-http.js';
import {caseListener} from '../../src/api/cases/archive-listener.js';

test('communication probes verify each direction-specific bearer without invoking business handlers',async()=>{
    const clientToken='a'.repeat(32),businessToken='b'.repeat(32);
    let calls=0;
    const stub=async()=>{calls++;};
    for(const [service,server,token,other] of [
        ['client',adminListener(clientToken,stub),clientToken,businessToken],
        ['business-admin',caseListener(businessToken,stub),businessToken,clientToken]
    ]){
        await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
        try {
            const url='http://127.0.0.1:'+server.address().port+'/internal/v1/communication-check';
            for(const h of [{},{Authorization:'Bearer '+other}]){
                assert.equal((await fetch(url,{method:'POST',headers:h})).status,401);
            }
            const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token}});
            assert.equal(response.status,200);
            assert.deepEqual((await response.json()).data,{service,protocol:'mtls-proxy-v1'});
            assert.equal(calls,0);
        } finally {await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
    }
});
