import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const run=(cmd,args)=>execFileSync(cmd,args,{cwd:root,encoding:'utf8'}).trim();
const images=['xyuno-v0-web:local','xyuno-v0-orders:local','xyuno-v1-web:local','xyuno-v1-client:local','xyuno-v1-business:local','xyuno-v1-platform:local','xyuno-local-relay:local'];
const entries=Object.fromEntries(images.map(name=>{
 const [image]=JSON.parse(run('docker',['image','inspect',name]));
 return [name,{id:image.Id,repoDigests:image.RepoDigests,os:image.Os,architecture:image.Architecture}];
}));
const sourceFiles=run('git',['ls-files','--modified','--others','--exclude-standard','-z']).split('\0').filter(Boolean).filter(path=>/^(deploy\/versions\/|xyuno-backend\/deploy\/containers\/Dockerfile|xyuno-backend\/services\/xinyuzhou-api\/src\/(runtime\/(server|v0-creators|business-admin|business-case-migration)\.ts|data\/cases\/v0-source\.ts)|xyuno-backend\/services\/service-admin-server\/src\/api\/admin-auth\.ts|xyuno-backend\/scripts\/package-server\.ts|xyuno-business-admin\/(vite\.config\.ts|src\/live\/(release-target|target|session)\.tsx?))$/.test(path)||path.startsWith('deploy/versions/')
  || path.startsWith('xyuno-business-admin/src/')
  || path.startsWith('packages/admin-ui/src/')
  || path === 'tools/business-v0-local/start.mjs');
const manifest={format:'xyuno-local-image-group-v1',sourceCommit:run('git',['rev-parse','HEAD']),dirtySourceHashes:Object.fromEntries(sourceFiles.filter(p=>!p.includes('__pycache__')).map(path=>[path,createHash('sha256').update(readFileSync(root+path)).digest('hex')])),images:entries,externalLegacy:JSON.parse(readFileSync(root+'.runtime/docker-versions/external-source-manifest.json','utf8'))};
mkdirSync(root+'.runtime/docker-versions',{recursive:true});
writeFileSync(root+'.runtime/docker-versions/release-manifest.json',JSON.stringify(manifest,null,2)+'\n');
// Override locks tag references to this machine's content-addressed image IDs.
for(const version of ['v0','v1']) {
 const names=version==='v0'?{web:'xyuno-v0-web:local',orders:'xyuno-v0-orders:local',migrate:'xyuno-v0-orders:local','legacy-api':'xyuno-local-relay:local','legacy-control':'xyuno-local-relay:local'}:{web:'xyuno-v1-web:local',client:'xyuno-v1-client:local',worker:'xyuno-v1-client:local',business:'xyuno-v1-business:local','service-admin':'xyuno-v1-platform:local','migrate-client':'xyuno-v1-client:local','initialize-client-archive':'xyuno-v1-client:local','migrate-business':'xyuno-v1-business:local','migrate-platform':'xyuno-v1-platform:local',peers:'xyuno-local-relay:local'};
 writeFileSync(root+`.runtime/docker-versions/compose.${version}.locked.json`,JSON.stringify({services:Object.fromEntries(Object.entries(names).map(([name,image])=>[name,{image:entries[image].id}]))},null,2)+'\n');
}
console.log('Recorded image IDs and per-version locked compose overrides in .runtime/docker-versions/');
