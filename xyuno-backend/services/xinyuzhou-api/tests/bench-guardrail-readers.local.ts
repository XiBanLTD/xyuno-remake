// Child process for bench-guardrail.local.ts with HEAVY_PROCESS=1: repeats the 30-day audit detail read
// on its own admin pool, so the readers' JS work does not share the benchmark's event loop.
import {Database} from '../src/data/database.js';
import {PgAuditStore} from '../src/data/security-audit/repository.js';
const db=new Database({...JSON.parse(process.env.PG_CONFIG!),max:Number(process.env.POOL_SIZE)},'public'),audit=new PgAuditStore(db,db,Number(process.env.READ_TIMEOUT),Number(process.env.TOTAL_CAP??0));
const period={start_at:new Date(Date.now()-30*86400e3).toISOString(),end_at:new Date(Date.now()+60e3).toISOString()};
let stop=false,runs=0;const ms:number[]=[],errors=new Map<string,number>();
process.on('message',()=>{stop=true;});
await Promise.all(Array.from({length:Number(process.env.HEAVY_READERS)},async()=>{while(!stop){const t0=performance.now();
  try{await audit.dashboardRecords({superadmin:true},period,{dimension:'all',scenario:'all',metric:'total',page:1,page_size:20});runs++;}
  catch(e){const code=(e as {code?:string}).code??'error';errors.set(code,(errors.get(code)??0)+1);}
  ms.push(performance.now()-t0);}}));
await db.close();
process.send!({runs,ms,errors:[...errors]},()=>process.exit(0));
