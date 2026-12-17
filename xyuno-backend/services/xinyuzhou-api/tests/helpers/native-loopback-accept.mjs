import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

let addon;
function loadAddon() {
    if (addon) return addon;
    const directory=mkdtempSync(join(tmpdir(),'xyuno-native-accept-'));
    const output=join(directory,'accept.node');
    const headers=join(dirname(dirname(realpathSync(process.execPath))),'include','node');
    try {
        const link=process.platform==='darwin'?['-bundle','-undefined','dynamic_lookup']:['-shared','-fPIC'];
        execFileSync('clang',[
            '-O2','-std=c11','-Wall','-Wextra','-Werror','-pthread',...link,'-I',headers,
            fileURLToPath(new URL('./native-loopback-accept.c',import.meta.url)),'-o',output,
        ]);
        addon=createRequire(import.meta.url)(output);
        return addon;
    } finally {
        rmSync(directory,{recursive:true,force:true});
    }
}

/** Test-only transport: hand each accepted TCP socket to the same HTTP server. */
export function listenWithNativeAccept(server) {
    if (server.listening || server.listenerCount('connection')===0)
        throw Error('Expected a new Node HTTP server');
    const api=loadAddon();
    const sockets=new Set();
    let closed=false;
    const {port,handle}=api.listen(fd=>{
        if (closed) return false;
        let socket;
        try {
            socket=new Socket({fd,readable:true,writable:true,allowHalfOpen:true});
        } catch {
            return false;
        }
        sockets.add(socket);
        socket.once('close',()=>sockets.delete(socket));
        try {
            socket.setNoDelay(true);
            server.emit('connection',socket);
        } catch (error) {
            socket.destroy();
            queueMicrotask(()=>{throw error;});
        }
        return true;
    });
    // Initialize HTTP's own timeout and connection tracking without opening a second listener.
    server.emit('listening');
    return {port,close(){
        if (closed) return;
        closed=true;
        api.close(handle);
        for (const socket of sockets) socket.destroy();
        server.close();
    }};
}
