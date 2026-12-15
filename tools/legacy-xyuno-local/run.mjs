import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,copyFileSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const commit='6b2807d962d1d7534dc5ed73b796aa715ab4e661';
const runtime=resolve(root,'.runtime/legacy-xyuno-local');
const source=resolve(runtime,'source');
function run(cmd,args,options={}) {const r=spawnSync(cmd,args,{cwd:root,stdio:'inherit',...options});if(r.status!==0)throw Error(`${cmd} failed (${r.status})`);return r;}
mkdirSync(runtime,{recursive:true});
const stamp=resolve(runtime,'baseline.json');
if(!existsSync(stamp)) {
 if(existsSync(source)) throw Error('Unrecorded source exists; verify its baseline before recording baseline.json.');
 mkdirSync(source);
 const archive=resolve(runtime,'baseline.tar');
 const r=spawnSync('git',['-C',resolve(root,'../xyuno'),'archive','--format=tar',commit],{cwd:root,maxBuffer:256*1024*1024});
 if(r.status!==0)throw Error('Cannot export fixed legacy commit');
 writeFileSync(archive,r.stdout);
 run('tar',['-xf',archive,'-C',source]);
 writeFileSync(stamp,JSON.stringify({commit,tree:'98c16f7b6d32301d028e2289d0919c90bc4b2699',patches:[]},null,2)+'\n');
}
if(JSON.parse(readFileSync(stamp)).commit!==commit)throw Error('Unexpected legacy baseline');
const deploy=resolve(source,'deploy/docker');
mkdirSync(deploy,{recursive:true});
for(const name of ['Dockerfile','Gateway.Dockerfile','start.sh','prepare.sh','compose.yaml','seed-app-login.mjs','haproxy.cfg'])copyFileSync(resolve(root,'tools/legacy-xyuno-local',name),resolve(deploy,name));
writeFileSync(resolve(source,'.dockerignore'),'deploy/docker/.runtime\n**/.env\n**/.env.*\n**/node_modules\n.git\n');
run('sh',[resolve(deploy,'prepare.sh')]);
// Keep buildx bookkeeping inside the workspace, and use the current Docker socket.
const cfg=resolve(runtime,'docker-config');mkdirSync(cfg,{recursive:true});
writeFileSync(resolve(cfg,'config.json'),JSON.stringify({cliPluginsExtraDirs:['/Applications/Docker.app/Contents/Resources/cli-plugins']}));
const context=spawnSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'});
if(context.status!==0)throw Error('Docker context unavailable');
if(!context.stdout.trim().startsWith('unix://'))throw Error('Only a local Unix Docker socket is allowed');
const env={...process.env,DOCKER_CONFIG:cfg,DOCKER_HOST:context.stdout.trim()};
const compose=['compose','-f',resolve(deploy,'compose.yaml')];
const action=process.argv[2]||'up';
if(action==='build')run('docker',[...compose,'build'],{env});
else if(action==='up')run('docker',[...compose,'up','-d','--build','--wait','--wait-timeout','180'],{env});
else if(action==='provision') {
 const state=resolve(deploy,'.runtime');
 const passwordFile=resolve(state,'app-password');
 const keyFile=resolve(state,'app-key.json');
 if(!existsSync(passwordFile))writeFileSync(passwordFile,randomBytes(16).toString('hex')+'\n',{mode:0o600});
 if(!existsSync(keyFile)) {
  const issued=spawnSync('docker',[...compose,'exec','-T','gateway','sh','/usr/local/bin/xyuno-start','issue-app-key'],{cwd:root,env,encoding:'utf8'});
  if(issued.status!==0)throw Error('Local gateway key issuance failed');
  const key=JSON.parse(issued.stdout);if(!key.api_key)throw Error('Gateway returned no App key');
  writeFileSync(keyFile,issued.stdout,{mode:0o600});
 }
 run('docker',[...compose,'exec','-T','webapp2','node','deploy/docker/seed-app-login.mjs'],{env,input:readFileSync(passwordFile,'utf8').trim()+'\n'+readFileSync(keyFile,'utf8').trim()+'\n',stdio:['pipe','inherit','inherit']});
}
else if(action==='stop')run('docker',[...compose,'stop'],{env});
else if(action==='status')run('docker',[...compose,'ps'],{env});
else throw Error('Usage: node tools/legacy-xyuno-local/run.mjs [up|build|provision|stop|status]');
