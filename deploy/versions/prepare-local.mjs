import {mkdirSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const directory=root+'.runtime/docker-versions/secrets';
mkdirSync(directory,{recursive:true,mode:0o700});
for(const name of ['pg_admin','v0_orders_migrate','v0_orders_run','v1_client_migrate','v1_client_run','v1_business_migrate','v1_business_run','v1_platform_migrate','v1_platform_run','v1_root_token','v1_service_token','v1_admin_peer','v1_asset_signing','v1_case_archive']) {
 const path=directory+'/'+name;
 if(!existsSync(path))writeFileSync(path,randomBytes(32).toString('hex')+'\n',{mode:0o600});
}
// This is an external-mode provenance record, not a claim of source packaging.
// Record current legacy source identity without exporting private state.
const legacy=process.argv[2];
const metadata={format:'xyuno-local-versions-v1',mode:'external-legacy-api',targetId:'v0-local-docker',api:'http://host.docker.internal:18084',management:'http://host.docker.internal:19190',legacyAuthorityDatabase:'external; not copied to this PostgreSQL instance',versions:{v0:{database:'xyuno_v0_orders'},v1:{databases:['xyuno_v1_client','xyuno_v1_business','xyuno_v1_platform']}},authentication:'No identity fixture or production credentials in images'};
if(legacy) {
 const git=(args)=>execFileSync('git',['-C',legacy,...args],{encoding:'utf8'}).trim();
 const names=git(['ls-files','--modified','--others','--exclude-standard','-z']).split('\0').filter(Boolean);
 const allowed=p=>/^(services\/xinyuzhou-api|packages\/xinyuzhou-contracts|apps\/webui|libs)\//.test(p)&&!/node_modules|\.runtime|(^|\/)\.env|(?:^|\/)(?:keys?|osskey|alikey)(?:$|\.)|\.(?:sqlite3?|db|pem|token|key)$/.test(p);
 metadata.legacySource={commit:git(['rev-parse','HEAD']),dirtySourceHashes:Object.fromEntries(names.filter(allowed).map(p=>[p,createHash('sha256').update(readFileSync(legacy+'/'+p)).digest('hex')]))};
}
writeFileSync(root+'.runtime/docker-versions/external-source-manifest.json',JSON.stringify(metadata,null,2)+'\n',{mode:0o600});
console.log('Local isolated secrets prepared; existing values preserved. No secret values printed.');
