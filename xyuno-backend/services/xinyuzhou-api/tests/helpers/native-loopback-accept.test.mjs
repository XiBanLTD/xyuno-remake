import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {Agent,createServer,request} from 'node:http';
import {connect} from 'node:net';
import test from 'node:test';
import {listenWithNativeAccept} from './native-loopback-accept.mjs';

// Run directly with node --test. Requires local clang and the executing Node's installed C headers.
test('native loopback accepts the original socket, preserves keep-alive and releases failed and idle sockets', async t=>{
    const agent=new Agent({keepAlive:true,maxSockets:1});
    const handler=createServer((req,res)=>res.end(JSON.stringify({
        address:req.socket.remoteAddress,port:req.socket.remotePort,
    })));
    const listener=listenWithNativeAccept(handler);
    t.after(()=>{agent.destroy();listener.close();});
    const path='http://127.0.0.1:'+listener.port;

    function lookup() {
        return new Promise((resolve,reject)=>{
            const req=request(path,{agent},response=>{
                const chunks=[];
                const clientPort=response.socket.localPort;
                response.on('error',reject);
                response.on('data',part=>chunks.push(part));
                response.once('end',()=>resolve({...JSON.parse(Buffer.concat(chunks)),clientPort,reused:req.reusedSocket}));
            });
            req.on('error',reject);
            req.end();
        });
    }

    const first=await lookup();
    assert.equal(first.address,'127.0.0.1');
    assert.ok(Number.isSafeInteger(first.port)&&first.port>0);
    assert.equal(first.port,first.clientPort);
    assert.equal(first.reused,false);
    assert.deepEqual(await lookup(),{...first,reused:true});

    const accepted=once(handler,'connection');
    const failingPeer=connect({host:'127.0.0.1',port:listener.port});
    await once(failingPeer,'connect');
    const [failedSocket]=await accepted;
    const failedClose=new Promise(resolve=>failedSocket.once('close',resolve));
    failingPeer.resetAndDestroy();
    await failedClose;
    assert.deepEqual(await lookup(),{...first,reused:true});

    const idle=connect({host:'127.0.0.1',port:listener.port});
    await once(idle,'connect');
    const idleClose=once(idle,'close');
    listener.close();
    listener.close();
    await idleClose;
    await assert.rejects(fetch(path));
});

test('process exit cleans up an unclosed native accept loop', async ()=>{
    const module=new URL('./native-loopback-accept.mjs',import.meta.url).href;
    const program=`
        import {createServer} from 'node:http';
        import {listenWithNativeAccept} from ${JSON.stringify(module)};
        const listener=listenWithNativeAccept(createServer((_req,res)=>res.end('fixture')));
        console.log(listener.port);
    `;
    const port=Number(execFileSync(process.execPath,['--input-type=module','-e',program],{encoding:'utf8',timeout:5000}));
    assert.ok(Number.isSafeInteger(port)&&port>0);
    await assert.rejects(fetch('http://127.0.0.1:'+port));
});
