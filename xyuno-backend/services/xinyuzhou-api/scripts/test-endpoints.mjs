import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
const base=resolve('dist/endpoint-reports');mkdirSync(base,{recursive:true});
// Every run gets its own directory; stale green reports cannot fill a failed run's gaps.
const directory=mkdtempSync(join(base,'run-'));
const files=readdirSync('dist/tests/endpoints').filter(file=>file.endsWith('.test.mjs')).sort().map(file=>'dist/tests/endpoints/'+file);
if(!files.length)throw Error('No compiled endpoint tests');
console.log('Endpoint reports: '+directory);
// Every file starts its own PostgreSQL cluster. Since the main pool is 8 (D1) a fully parallel run on a 12-core host intermittently
// exhausted host resources and failed with 53300; four files at a time stays clear of it.
const run=spawnSync(process.execPath,['--test','--test-concurrency=4',...files],{stdio:'inherit',env:{...process.env,XYUNO_ENDPOINT_REPORT_DIR:directory}});
const summary=spawnSync(process.execPath,['scripts/summarize-endpoints.mjs',directory],{stdio:'inherit'});
process.exitCode=run.status??1;if(process.exitCode===0)process.exitCode=summary.status??1;
