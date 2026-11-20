import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import type {Pool} from 'pg';
/** Read-only imports of old Python source; all state and encryption keys are temporary. */
export async function bootstrapLegacyPlatform(pool:Pool,directory:string,postgres:{host:string;port:number;user:string;database:string}){
 const python=process.env.XYUNO_TEST_PYTHON||'/private/tmp/xyuno-python-control-acceptance/bin/python';
 const source=process.env.XYUNO_LEGACY_APPS||'/Users/markqin/xb-project/xyuno/apps';
 const dsn=`host=${postgres.host} port=${postgres.port} user=${postgres.user} dbname=${postgres.database}`;
 const path=join(directory,'isolated-platform.sqlite');
 const run=(operation:string,input:unknown={})=>{
  const program=`import sys,json,time,os\nsys.path.insert(0,sys.argv[1]);sys.path.insert(0,os.path.dirname(sys.argv[1]))\nfrom webui.tenancy import Tenancy\nfrom webui.access import ROOT,AccessError\nfrom webui.platform_db import bootstrap\nfrom cryptography.hazmat.primitives.ciphers.aead import AESGCM\nfrom pathlib import Path\nbody=json.load(sys.stdin)\noperation=sys.argv[4]\nif operation=='bootstrap':\n bootstrap(sys.argv[3]); access=Tenancy(sys.argv[2],sys.argv[3]); from webui.voices import Voices; Voices(access,lambda f,*a,**k:f(*a,**k),None,[]); print('{}');sys.exit(0)\naccess=Tenancy.__new__(Tenancy);access.path=sys.argv[2];access.dsn=sys.argv[3];access.secret_cipher=AESGCM(Path(sys.argv[2]+'.sk-key').read_bytes())\nif 'now' in body: time.time=lambda:body['now']\ntry:\n if operation=='mutate': value=access.mutate(body.get('actor',ROOT),body['body'])\n elif operation=='resolve': value=access.resolve(key=body.get('key'),key_id=body.get('key_id'))\n elif operation=='application': value=access.application(body.get('actor',ROOT),body['id'])\n elif operation=='view': value=access.view(body.get('actor',ROOT))\n elif operation=='registration': value=access.provision_web_account(body['app_id'],body['subject'])\n else: raise RuntimeError('Unsupported fixture operation')\n print(json.dumps({'ok':value},ensure_ascii=False))\nexcept AccessError as error: print(json.dumps({'status':error.status,'message':error.message},ensure_ascii=False))\n`;
  return JSON.parse(execFileSync(python,['-B','-c',program,source,path,dsn,operation],{encoding:'utf8',input:JSON.stringify(input),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}));
 };
 run('bootstrap');
 // Same post-Tenancy PG-only table as tools/migrate_platform_db.py:55.
 await pool.query('CREATE TABLE IF NOT EXISTS platform.application_releases(app_id TEXT PRIMARY KEY REFERENCES platform.managed_apps(id),version BIGINT NOT NULL,config TEXT NOT NULL)');
 return {run,path,dsn,source,secret:readFileSync(path+'.sk-key'),python};
}
