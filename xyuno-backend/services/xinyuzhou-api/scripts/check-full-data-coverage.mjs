import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
const directory=resolve(process.argv[2]);
const baseline=JSON.parse(readFileSync(resolve('../../docs/records/local-copy-upgrade-20261117/final-endpoints/summary.json'),'utf8'));
const actual=JSON.parse(readFileSync(join(directory,'summary.json'),'utf8'));
const key=r=>r.method+' '+r.path,lookup=new Map(actual.endpoints.map(r=>[key(r),r]));
const report={baselineTemplates:baseline.methodPaths,actualTemplates:actual.methodPaths,missing:baseline.endpoints.filter(r=>!lookup.has(key(r))).map(key),lostSuccess:baseline.endpoints.filter(r=>r.success&&!lookup.get(key(r))?.success).map(key),failedRequests:actual.failed,fullDataReports:[]};
for(const file of readdirSync(directory).filter(f=>f.endsWith('.json')&&f!=='summary.json'&&f!=='coverage.json')){
 const r=JSON.parse(readFileSync(join(directory,file),'utf8'));if(!r.cases)continue;
 report.fullDataReports.push({file,mode:r.databaseFixture?.mode,originalRows:r.databaseFixture?.originalRows,originalRowsDeletedDuringPreparation:r.databaseFixture?.originalRowsDeletedDuringPreparation,blockedExternalRequests:r.databaseFixture?.blockedExternalRequests});
}
writeFileSync(join(directory,'coverage.json'),JSON.stringify(report,null,2)+'\n');
assert.deepEqual(report.missing,[]);assert.deepEqual(report.lostSuccess,[]);assert.equal(report.failedRequests,0);
for(const r of report.fullDataReports){assert.equal(r.mode,'restored-full-data');assert.equal(r.originalRows,261573);assert.equal(r.originalRowsDeletedDuringPreparation,0);assert.equal(r.blockedExternalRequests,0)}
console.log(JSON.stringify(report,null,2));
