import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
const base=resolve('dist/endpoint-reports');mkdirSync(base,{recursive:true});
// Every run gets its own directory; stale green reports cannot fill a failed run's gaps.
const directory=mkdtempSync(join(base,'run-'));
const files=readdirSync('dist/tests/endpoints').filter(file=>file.endsWith('.test.mjs')).sort().map(file=>'dist/tests/endpoints/'+file);
if(!files.length)throw Error('No compiled endpoint tests');
console.log('Endpoint reports: '+directory);
const run=spawnSync(process.execPath,['--test',...files],{stdio:'inherit',env:{...process.env,XYUNO_ENDPOINT_REPORT_DIR:directory}});
const summary=spawnSync(process.execPath,['scripts/summarize-endpoints.mjs',directory],{stdio:'inherit'});
process.exitCode=run.status??1;if(process.exitCode===0)process.exitCode=summary.status??1;
