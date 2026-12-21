import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
export interface SupportEventPage {
    items:{seq:number;ticket_id:string}[];
    cursor:number;
    reset:boolean;
    scope:{tenant_id:string|null;access:string};
    actor_id:string;
}
interface SupportConnectionLog { request_id:string; timestamp:string; started:number }
// Same shape as HTTP access logs; never the token, ticket or close reason text.
function logSupportConnection(log:SupportConnectionLog,fields:{status:number;outcome:string;close_code?:number;authorized?:boolean;admin_id?:string;tenant_id?:string|null}) {
    console.log(JSON.stringify({
        event:'api_access',service:'business-admin-server',timestamp:log.timestamp,request_id:log.request_id,
        api_id:'GET /admin/v1/product/tickets/events/ws',method:'GET',...fields,
        duration_ms:Math.round((performance.now()-log.started)*100)/100,
    }));
}
function closeOutcome(code:number) {
    if(code===1000||code===1001||code===1005)return 'completed';
    if(code===1006)return 'aborted';
    return code>=4000&&code<5000?'client_error':'server_error';
}
/** Admin credentials never enter the user social socket. Every durable read reauthorizes. */
export function supportSockets(read:(token:string,after:number|null)=>Promise<SupportEventPage>,version:number) {
    const server=new WebSocketServer({noServer:true,maxPayload:2048,perMessageDeflate:false});
    const budgets=new Map<string,number>();
    let stopped=false;
    server.on('connection',(socket:WebSocket,_req:IncomingMessage,log:SupportConnectionLog)=>{
        let token:string|undefined,cursor:number|null=null,scope:string|undefined,actor:string|undefined,tenant:string|null=null,busy=false,closed=false;
        let timer:ReturnType<typeof setTimeout>|undefined;
        const send=(value:unknown)=>{
            if(socket.readyState!==WebSocket.OPEN)return;
            if(socket.bufferedAmount>262144){socket.close(1013,'Slow consumer');return;}
            socket.send(JSON.stringify(value));
        };
        const fail=(error:unknown)=>{
            const problem=error as {status?:number;kind?:string};
            const status=problem?.status ?? (problem?.kind==='unauthorized'?401:problem?.kind==='forbidden'?403:undefined);
            socket.close(status===401?4001:status===403?4003:1013,'Authorization or service unavailable');
        };
        const poll=async()=>{
            if(closed || stopped || busy || !token)return;
            busy=true;
            try {
                const page=await read(token,cursor);
                if(closed || socket.readyState!==WebSocket.OPEN)return;
                const fresh=JSON.stringify(page.scope);
                if(scope!==undefined && (scope!==fresh || actor!==page.actor_id)){socket.close(4003,'Permission scope changed');return;}
                if(scope===undefined){
                    const key=page.actor_id+':'+fresh;
                    if((budgets.get(key)??0)>=4){socket.close(1013,'Connection budget exceeded');return;}
                    actor=page.actor_id;tenant=page.scope.tenant_id;scope=fresh;budgets.set(key,(budgets.get(key)??0)+1);
                    send({type:'ready',cursor:cursor??page.cursor,version,scope:page.scope});
                }
                if(page.reset) send({type:'reset',cursor:page.cursor,version,scope:page.scope,reason:'cursor_out_of_range'});
                else for(const item of page.items) {
                    if(item.seq>(cursor??-1))send({type:'ticket.updated',...item,version,scope:page.scope});
                }
                cursor=page.cursor;
                send({type:'checkpoint',cursor,version,scope:page.scope});
                timer=setTimeout(()=>void poll(),page.items.length===100?50:1000);timer.unref();
            } catch(error){fail(error);} finally{busy=false;}
        };
        const authTimer=setTimeout(()=>socket.close(4001,'Authentication required'),5000);authTimer.unref();
        socket.on('message',raw=>{
            try{
                const msg=JSON.parse(raw.toString());
                if(token || !msg || msg.type!=='auth' || typeof msg.token!=='string' || !/^[^\s]{8,1024}$/.test(msg.token) ||
                    (msg.after_seq!==undefined && (!Number.isSafeInteger(msg.after_seq)||msg.after_seq<0))){socket.close(4001,'Invalid authentication frame');return;}
                token=msg.token;cursor=msg.after_seq??null;clearTimeout(authTimer);void poll();
            }catch{socket.close(4001,'Invalid authentication frame');}
        });
        socket.on('error',()=>{});
        let alive=true;socket.on('pong',()=>{alive=true;});
        const heartbeat=setInterval(()=>{if(!alive || socket.readyState===WebSocket.CLOSING){socket.terminate();return;}alive=false;socket.ping();},5000);heartbeat.unref();
        socket.on('close',code=>{logSupportConnection(log,{status:101,outcome:closeOutcome(code),close_code:code,authorized:scope!==undefined,...(actor!==undefined?{admin_id:actor,tenant_id:tenant}:{})});closed=true;clearInterval(heartbeat);clearTimeout(authTimer);clearTimeout(timer);if(scope!==undefined){const key=actor+':'+scope;const n=(budgets.get(key)??1)-1;if(n)budgets.set(key,n);else budgets.delete(key);}});
    });
    return {
        upgrade(req:IncomingMessage,socket:Duplex,head:Buffer){
            const log={request_id:randomUUID(),timestamp:new Date().toISOString(),started:performance.now()};
            if(stopped || server.clients.size>=64){socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');logSupportConnection(log,{status:503,outcome:'server_error'});return;}
            server.handleUpgrade(req,socket,head,ws=>server.emit('connection',ws,req,log));
        },
        close(){stopped=true;for(const socket of server.clients)socket.close(1001,'Server restarting');server.close();},
    };
}
