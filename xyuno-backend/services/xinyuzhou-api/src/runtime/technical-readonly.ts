import http from 'node:http';
import {readFileSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {PoolConfig} from 'pg';
import {Database} from '../data/database.js';
import {ModelRegistry} from './inference-models.js';
import {credentialFromToken} from '../infrastructure/inference/credentials.js';
import {createHttpApp} from '../api/http-app.js';
import {BusinessError} from '../api/errors.js';

export interface ReadonlyTechnicalOptions {
    postgres:string|PoolConfig; schema?:string; credentialFile:string; management:string;
}
/** Read composition only: no application, jobs, migrations, recovery or maintenance. */
export function createReadonlyTechnicalServer(options:ReadonlyTechnicalOptions) {
    const connection=typeof options.postgres==='string'?{connectionString:options.postgres}:options.postgres;
    const database=new Database({...connection,options:[connection.options,'-c default_transaction_read_only=on'].filter(Boolean).join(' ')},options.schema??'webapp2');
    if(statSync(options.credentialFile).mode&0o077)throw Error('Service credential must be private');
    const token=readFileSync(options.credentialFile,'utf8').trim();
    if(!/^[a-f0-9]{64}$/.test(token))throw Error('Invalid service credential');
    const registry=new ModelRegistry(database,{token,...credentialFromToken(token)},options.management);
    const ready=database.query<{mode:string}>("SELECT current_setting('transaction_read_only') AS mode").then(result=>{
        if(result.rows[0].mode!=='on')throw Error('Technical source connection must be read-only');
    });
    // The HTTP boundary reports readiness failure; do not create background work.
    void ready.catch(()=>{});
    const app=createHttpApp({
        health:async()=>{try{await ready;await database.query('SELECT 1');return true;}catch{return false;}},
        route:async(request,url)=>{
            await ready;
            if(request.method!=='GET')throw new BusinessError(405,'read_only','当前技术数据源仅提供只读查询。',{allow:['GET']});
            const result=await registry.manage(request,url.pathname.replace(/^\/admin\/v1/,'')+url.search,undefined);
            return {...result,source_scope:{readonly:true,source:'configured_technical_database',recovery_enabled:false,maintenance_enabled:false}};
        },
    },error=>error instanceof BusinessError?{status:error.status,code:error.code,message:error.message,details:error.extra||error.details}:undefined,'service-admin');
    const server=http.createServer(app);
    let closing:Promise<void>|undefined;
    const close=()=>closing??=(async()=>{
        if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
        await database.close();
    })();
    return {server,ready,close,database};
}

export function readonlyTechnicalMain() {
    const file=process.env.TECHNICAL_READONLY_CONFIG;
    if(!file||!isAbsolute(file))throw Error('TECHNICAL_READONLY_CONFIG must be an explicit absolute configuration path');
    const config=JSON.parse(readFileSync(file,'utf8')) as ReadonlyTechnicalOptions&{port:number};
    if(!Number.isSafeInteger(config.port)||config.port<1||config.port>65535)throw Error('Invalid read-only technical port');
    const runtime=createReadonlyTechnicalServer(config);
    for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void runtime.close().catch(()=>{process.exitCode=1;});});
    runtime.server.on('error',()=>{void runtime.close();process.exitCode=1;});
    runtime.server.listen(config.port,'127.0.0.1',()=>console.log('Read-only technical API listening on 127.0.0.1:'+config.port+'; recovery/maintenance disabled.'));
    return runtime;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)readonlyTechnicalMain();
