import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
const directory=resolve(process.argv[2]||'dist/endpoint-reports');
const reports=readdirSync(directory).filter(file=>file.endsWith('.json')&&file!=='summary.json').map(file=>({file,...JSON.parse(readFileSync(join(directory,file),'utf8'))})).filter(report=>Array.isArray(report.cases));
if(!reports.length)throw Error('No endpoint request reports: '+directory);
const endpoints=new Map(),groups=[];
for(const report of reports){
 groups.push({name:report.name,file:report.file,requests:report.cases.length,passed:report.cases.filter(c=>c.passed).length,failed:report.cases.filter(c=>!c.passed).length});
 for(const item of report.cases){
  const route=item.route.replace(/:[A-Za-z][A-Za-z0-9_]*/g,':id'),key=item.method+' '+route;
  const row=endpoints.get(key)||{method:item.method,path:route,cases:0,passed:0,failed:0,statuses:{},success:false,assertions:[],reports:[]};
  row.cases++;row[item.passed?'passed':'failed']++;row.statuses[item.actualStatus??'no-response']=(row.statuses[item.actualStatus??'no-response']||0)+1;
  if(item.passed&&(item.actualStatus===101||(item.actualStatus>=200&&item.actualStatus<300)))row.success=true;
  row.assertions=[...new Set([...row.assertions,...item.assertions||[]])];row.reports=[...new Set([...row.reports,report.file])];endpoints.set(key,row);
 }
}
const rows=[...endpoints.values()].sort((a,b)=>a.path.localeCompare(b.path)||a.method.localeCompare(b.method));
const summary={generatedAt:new Date().toISOString(),groups,requests:groups.reduce((n,r)=>n+r.requests,0),passed:groups.reduce((n,r)=>n+r.passed,0),failed:groups.reduce((n,r)=>n+r.failed,0),methodPaths:rows.length,withSuccess:rows.filter(r=>r.success).length,expectedRejectionOnly:rows.filter(r=>!r.success&&r.failed===0).map(r=>({method:r.method,path:r.path,statuses:r.statuses})),endpoints:rows};
writeFileSync(join(directory,'summary.json'),JSON.stringify(summary,null,2)+'\n');
const lines=['# 逐接口请求记录','',`共 ${summary.methodPaths} 个去重的方法/路径模板，${summary.requests} 次 HTTP/WS 请求，${summary.passed} 次符合预期、${summary.failed} 次失败。包含 ${summary.expectedRejectionOnly.length} 个仅验证预期方法拒绝的模板，不能视为成功业务接口。`,'','外部模型、邮件、OSS 使用模拟；Express、路由、业务层、Drizzle、隔离 PostgreSQL 实际执行。具体断言在测试源文件，逐请求输入/响应和状态在对应 JSON；这些统计不代表所有输入组合或压力测试覆盖。','','| 方法 | 路径 | 请求数 | 实际状态码:次数 | 正常成功链 | 记录 |','| --- | --- | ---: | --- | --- | --- |',...rows.map(r=>`| ${r.method} | \`${r.path}\` | ${r.cases} | ${Object.entries(r.statuses).map(([s,n])=>`${s}:${n}`).join(', ')} | ${r.success?'是':'仅预期拒绝'} | ${r.reports.map(file=>`[${file}](${file})`).join(', ')} |`)];
writeFileSync(join(directory,'MATRIX.md'),lines.join('\n')+'\n');
console.log(JSON.stringify({directory,requests:summary.requests,passed:summary.passed,failed:summary.failed,methodPaths:summary.methodPaths,withSuccess:summary.withSuccess,expectedRejectionOnly:summary.expectedRejectionOnly},null,2));
if(summary.failed)process.exitCode=1;
