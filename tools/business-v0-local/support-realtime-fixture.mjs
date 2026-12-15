// Controlled local-only support fixture. Never accepts an external DSN or ticket id.
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
const require=createRequire(new URL('../../xyuno-backend/services/xinyuzhou-api/package.json',import.meta.url));
const {Client}=require('pg');
const root=new URL('../../',import.meta.url);
const version=process.argv[2],text=process.argv[3]??`用户实时测试 ${new Date().toLocaleTimeString('zh-CN',{hour12:false})}`;
if(!['v0','v1'].includes(version)||!text.trim()||text.length>4000)throw Error('Usage: node tools/business-v0-local/support-realtime-fixture.mjs v0|v1 [text]');
const local=JSON.parse(readFileSync(new URL('.runtime/dev-admin/environment.json',root)));
const url=new URL(local.WEBAPP2_DATABASE_URL);
if(url.hostname!=='localhost'||!url.searchParams.get('host')?.startsWith('/private/tmp/xyuno-admin-pg-'))throw Error('Expected verified local PostgreSQL');
url.pathname='/'+(version==='v0'?JSON.parse(readFileSync(new URL('.runtime/business-v0-local/baseline-metadata.json',root))).database:'xyuno_client_admin_history_20261117');
const ticket=version==='v0'?'ticket_cb761962-37aa-4cdf-9f02-f2efbf5c96bd':'ticket_d32b3350-c1ca-473f-a188-531be1052ebd';
const c=new Client({connectionString:url.href});await c.connect();
try{
 await c.query('BEGIN');await c.query('SET search_path=webapp2,public');
 const row=(await c.query('SELECT id,account_id,status FROM product_tickets WHERE id=$1 FOR UPDATE',[ticket])).rows[0];
 if(!row||row.status==='closed')throw Error('Expected open local fixture ticket');
 const id='support_msg_'+randomUUID();
 await c.query("INSERT INTO product_ticket_messages(id,ticket_id,author_id,author_role,text,attachments) VALUES($1,$2,$3,'user',$4,'[]')",[id,ticket,row.account_id,text]);
 await c.query("UPDATE product_tickets SET status='open',operator_read_at=NULL,updated_at=now() WHERE id=$1",[ticket]);
 await c.query("SELECT pg_advisory_xact_lock(hashtextextended('product:event-order',0))");
 const event=(await c.query("INSERT INTO product_events(account_id,kind,resource_id,payload) VALUES($1,'support_ticket_changed',$2,'{}') RETURNING seq",[row.account_id,ticket])).rows[0];
 await c.query('COMMIT');console.log(JSON.stringify({version,ticket_id:ticket,message_id:id,seq:Number(event.seq),text}));
}catch(error){await c.query('ROLLBACK');throw error;}finally{await c.end();}
