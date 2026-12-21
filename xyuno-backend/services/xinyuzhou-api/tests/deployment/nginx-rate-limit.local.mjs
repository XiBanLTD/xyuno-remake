// Local-only acceptance for deploy/nginx/rate-limit-*.conf.example with a real nginx binary.
// Renders a loopback config that includes the example files unchanged, then checks:
// nginx -t, burst admission, 429 JSON body and headers, login limit, connection limit and that
// requests under the rate are never rejected.
// Run: XYUNO_TEST_NGINX=/private/tmp/xyuno-nginx-build/install/sbin/nginx node tests/deployment/nginx-rate-limit.local.mjs
import http from 'node:http';
import {spawnSync,spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
const nginx=process.env.XYUNO_TEST_NGINX;
assert.ok(nginx,'Set XYUNO_TEST_NGINX to a local nginx binary');
const examples=resolve(import.meta.dirname,'../../../../deploy/nginx');
const dir=mkdtempSync(join(tmpdir(),'xyuno-nginx-limit-'));mkdirSync(join(dir,'logs'));
// Upstream that holds /slow open so concurrent connections can be counted.
const upstream=http.createServer((req,res)=>{
  const hold=req.url.startsWith('/admin/v1/slow')?1500:0;
  setTimeout(()=>{res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');},hold);
});
await new Promise(r=>upstream.listen(0,'127.0.0.1',r));
const up=upstream.address().port,port=up+1;
// Same per-location lines as the README recommends for the business admin edge.
writeFileSync(join(dir,'nginx.conf'),`
worker_processes 1;
pid ${dir}/nginx.pid;
error_log ${dir}/logs/error.log warn;
events { worker_connections 256; }
http {
  access_log off;
  client_body_temp_path ${dir}/body; proxy_temp_path ${dir}/proxy; fastcgi_temp_path ${dir}/fcgi;
  uwsgi_temp_path ${dir}/uwsgi; scgi_temp_path ${dir}/scgi;
  include ${examples}/rate-limit-zones.conf.example;
  server {
    listen 127.0.0.1:${port};
    include ${examples}/rate-limit-server.conf.example;
    location ^~ /admin/v1/ {
      limit_req zone=xyuno_admin_api burst=100 nodelay;
      limit_conn xyuno_admin_conn 64;
      proxy_pass http://127.0.0.1:${up};
    }
    location ~ "^/api/admin-auth/login/" {
      limit_req zone=xyuno_admin_login burst=10 nodelay;
      proxy_pass http://127.0.0.1:${up};
    }
  }
}`);
const test=spawnSync(nginx,['-t','-p',dir,'-c',join(dir,'nginx.conf')],{encoding:'utf8'});
console.log('nginx -t:',test.status===0?'ok':test.stderr);
assert.equal(test.status,0);
const server=spawn(nginx,['-p',dir,'-c',join(dir,'nginx.conf'),'-g','daemon off;'],{stdio:'inherit'});
// Reused connections: this Mac resets bursts of new connections beyond somaxconn=128.
const agent=new http.Agent({keepAlive:true,maxSockets:50});
// The connection check needs more sockets than the 64-connection limit.
const wide=new http.Agent({keepAlive:true,maxSockets:100});
const get=(path,via=agent)=>new Promise((resolveGet,reject)=>{
  http.get({host:"127.0.0.1",port,path,agent:via},res=>{let body='';res.setEncoding('utf8');res.on('data',c=>body+=c);
    res.on('end',()=>resolveGet({status:res.statusCode,body,type:res.headers['content-type'],retry:res.headers['retry-after']}));}).on('error',reject);
});
try{
  for(let i=0;i<50;i++){try{await get('/admin/v1/ping');break;}catch{await new Promise(r=>setTimeout(r,100));}}
  await Promise.all(Array.from({length:50},()=>get("/admin/v1/slow")));
  await Promise.all(Array.from({length:60},()=>get("/admin/v1/slow",wide)));
  await new Promise(r=>setTimeout(r,3000));
  // 1. A burst of 200 at once: about rate+burst pass, the rest get the JSON 429.
  const burst=await Promise.all(Array.from({length:200},()=>get('/admin/v1/ping')));
  const passed=burst.filter(r=>r.status===200).length,limited=burst.filter(r=>r.status===429);
  console.log(`admin burst 200: ${passed} passed, ${limited.length} limited`);
  assert.ok(passed>=100&&passed<=110,'burst admission near burst+1');
  assert.equal(passed+limited.length,200);
  const sample=limited[0];
  console.log('429 response:',sample.type,'Retry-After',sample.retry,sample.body);
  assert.equal(sample.type,'application/json');
  assert.equal(sample.retry,'1');
  assert.deepEqual(JSON.parse(sample.body),{error:{code:'rate_limited',message:'请求过于频繁，请稍后重试。'}});
  // 2. Steady traffic under the rate (25 r/s for 4 s) after the bucket drains: no rejections.
  await new Promise(r=>setTimeout(r,2500));
  let steadyRejected=0;
  for(let i=0;i<100;i++){const r=await get('/admin/v1/ping');if(r.status!==200)steadyRejected++;await new Promise(r=>setTimeout(r,40));}
  console.log('admin steady 25 r/s for 4 s: rejected',steadyRejected);
  assert.equal(steadyRejected,0);
  // 3. Login: 20/min with burst 10 lets about 11 through at once.
  const logins=await Promise.all(Array.from({length:30},()=>get('/api/admin-auth/login/password')));
  const loginPassed=logins.filter(r=>r.status===200).length;
  console.log('admin login burst 30: passed',loginPassed);
  assert.ok(loginPassed>=10&&loginPassed<=12);
  // 4. Concurrent connections: 80 slow requests, at most 64 in flight are admitted.
  await new Promise(r=>setTimeout(r,2500));
  const slow=await Promise.all(Array.from({length:80},()=>get("/admin/v1/slow",wide)));
  const slowPassed=slow.filter(r=>r.status===200).length;
  console.log('admin 80 concurrent slow requests: passed',slowPassed,'limited',80-slowPassed);
  assert.ok(slowPassed<=64&&slowPassed>=60);
  console.log('PASS');
}finally{
  server.kill("SIGQUIT");agent.destroy();wide.destroy();upstream.close();
  await new Promise(r=>server.on('exit',r));rmSync(dir,{recursive:true,force:true});
}
