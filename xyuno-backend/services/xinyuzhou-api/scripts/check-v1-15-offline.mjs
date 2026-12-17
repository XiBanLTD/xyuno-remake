import {spawnSync} from 'node:child_process';
import {accessSync,constants,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('..',import.meta.url));
const suites=[
    ['provider_signing','bun','aliyun-active-guard.test.ts'],
    ['provider_quota','node','moderation-provider-quota.integration.test.ts'],
    ['monitoring_reconciliation','node','moderation-monitor.integration.test.mjs'],
    ['rollout_rollback','node','guardrail-local-rollout.integration.test.ts'],
    ['offline_rehearsal','bun','v1-15-offline-rehearsal.integration.test.mjs'],
];
const checks=[];
// Keep nested PostgreSQL socket paths below macOS's Unix-socket path limit.
const evidenceRoot=mkdtempSync('/tmp/xyuno-v1-15-');
const preload='./tests/helpers/v1-15-loopback-only.mjs';

function countIfPresent(report,pattern) {
    const value=pattern.exec(report)?.[1];
    return value===undefined?null:Number(value);
}

function nodeCounts(report) {
    const keys=['tests','pass','fail','cancelled','skipped','todo'];
    return Object.fromEntries(keys.map(key=>[key,countIfPresent(report,new RegExp('^# '+key+' (\\d+)$','m'))]));
}

function bunCounts(report) {
    const root=report.match(/<testsuites\s[^>]*>/)?.[0]??'';
    const counts=Object.fromEntries(Object.entries({tests:'tests',fail:'failures',skipped:'skipped'}).map(
        ([key,attribute])=>[key,countIfPresent(root,new RegExp('\\b'+attribute+'="(\\d+)"'))],
    ));
    return {...counts,pass:Object.values(counts).some(value=>value===null)?null:counts.tests-counts.fail-counts.skipped,
        cancelled:0,todo:0};
}

try {
    const pgBin=process.env.XINYUZHOU_TEST_PG_BIN;
    if(!pgBin||!isAbsolute(pgBin)) throw Error('missing_pg_bin');
    for(const name of ['initdb','pg_ctl','postgres']) accessSync(join(pgBin,name),constants.X_OK);
    const env={
        PATH:process.env.PATH??'/usr/bin:/bin', HOME:evidenceRoot,TMPDIR:evidenceRoot,
        LANG:'C',XINYUZHOU_TEST_PG_BIN:pgBin,XYUNO_SPLIT_ENDPOINTS:'1',
    };
    for(const [name,runtime,file] of suites) {
        const id='V1-15.offline.'+name;
        const testPath='./tests/split/'+file;
        const xml=join(evidenceRoot,name+'.xml');
        const args=runtime==='bun'
            ? ['test','--no-env-file','--preload',preload,'--reporter','junit','--reporter-outfile',xml,testPath]
            : ['--import','tsx','--import',preload,'--test','--test-reporter=tap',testPath];
        const result=spawnSync(runtime==='bun'?'bun':process.execPath,args,{cwd,env,encoding:'utf8',maxBuffer:4*1024*1024});
        const output=(result.stdout??'')+'\n'+(result.stderr??'');
        let counts;
        if(runtime==='bun') {
            try { counts=bunCounts(readFileSync(xml,'utf8')); }
            catch { counts=bunCounts(''); }
        } else counts=nodeCounts(output);
        const blocked=output.includes('V1_15_EGRESS_BLOCKED');
        const missing=Object.values(counts).some(value=>value===null);
        const status=result.error||result.signal||missing||counts.cancelled ? 'error'
            : blocked||result.status!==0||counts.fail ? 'fail'
                : counts.skipped||counts.todo||counts.tests===0 ? 'skip' : counts.pass===counts.tests ? 'pass' : 'error';
        checks.push({id,status,evidence:{file,runtime,exit_code:result.status,signal:result.signal,
            error_code:result.error?.code,blocked_external_http:blocked,...counts}});
    }
} catch {
    checks.push({id:'V1-15.offline.setup',status:'error',
        evidence:{reason:'Set XINYUZHOU_TEST_PG_BIN to an absolute directory with executable initdb, pg_ctl and postgres.'}});
} finally {
    rmSync(evidenceRoot,{recursive:true,force:true});
}
const summary=Object.fromEntries(['pass','fail','error','skip'].map(status=>[status,checks.filter(check=>check.status===status).length]));
process.exitCode=summary.pass===suites.length?0:1;
console.log(JSON.stringify({schema_version:1,checks,summary}));
