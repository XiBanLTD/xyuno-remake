import {parsePythonJson} from '../business/synchronization/values.js';
import type { UpstreamJournal,OperationRow,ObjectValue } from '../ports/synchronization.js';
import { pythonJson } from '../business/synchronization/values.js';
import {JournalConstraintError} from '../ports/synchronization.js';
export interface JournalDatabase {exec(sql:string):void;query(sql:string):{get(...values:(string|number|null)[]):unknown;all(...values:(string|number|null)[]):unknown[];run(...values:(string|number|null)[]):{changes:number}};transaction<T>(action:()=>T):{immediate():T};close():void;}
export class SqliteSynchronizationJournal implements UpstreamJournal {
 constructor(private readonly db:JournalDatabase,private readonly namespace:string){}
 async initialize(){this.db.exec(`CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,action TEXT NOT NULL,sn TEXT NOT NULL,app_code TEXT,status TEXT NOT NULL,created_at TEXT DEFAULT(strftime('%Y-%m-%dT%H:%M:%SZ','now')),result TEXT,actor_id TEXT NOT NULL DEFAULT 'root'); CREATE TABLE IF NOT EXISTS cloud_snapshots(namespace TEXT NOT NULL,kind TEXT NOT NULL,identity TEXT NOT NULL,data TEXT NOT NULL,checked_at TEXT NOT NULL,PRIMARY KEY(namespace,kind,identity));`);const cols=this.db.query('PRAGMA table_info(operations)').all() as {name:string}[];if(!cols.some(x=>x.name==='actor_id'))this.db.exec("ALTER TABLE operations ADD COLUMN actor_id TEXT NOT NULL DEFAULT 'root'");}
 async recover(){this.db.query("UPDATE operations SET status='uncertain',result=? WHERE status='running'").run(pythonJson({message:'服务重启，操作结果待核实；请刷新云端状态。'},false));}
 async operation(id:unknown){return this.db.query('SELECT * FROM operations WHERE id=?').get(typeof id==='string'?id:null) as OperationRow|null;}
 async reserve(row:Omit<OperationRow,'created_at'|'result'>){return this.db.transaction(()=>{
  const previous=this.db.query('SELECT * FROM operations WHERE id=?').get(row.id) as OperationRow|null;
  if(previous){if(previous.fingerprint!==row.fingerprint)throw new JournalConstraintError('fingerprint');return {operation_id:row.id,status:previous.status,replayed:true as const,result:previous.result?parsePythonJson(previous.result):null};}
  if(this.db.query("SELECT 1 FROM operations WHERE sn=? AND (status='running' OR (status='uncertain' AND COALESCE(json_extract(result,'$.reconciliation.kind'),'')<>'verified_absent'))").get(row.sn))throw new JournalConstraintError('sn_busy');
  this.db.query('INSERT INTO operations(id,fingerprint,action,sn,app_code,status,actor_id) VALUES(?,?,?,?,?,?,?)').run(row.id,row.fingerprint,row.action,row.sn,row.app_code,row.status,row.actor_id);return null;
 }).immediate();}
 async finish(id:string,status:string,result:ObjectValue){this.db.query('UPDATE operations SET status=?,result=? WHERE id=?').run(status,pythonJson(result,false),id);}
 async markUncertain(id:string){this.db.query("UPDATE operations SET status='uncertain' WHERE id=?").run(id);}
 async running(sn:string){return !!this.db.query("SELECT 1 FROM operations WHERE sn=? AND status='running'").get(sn);}
 async reconcile(id:string,previous:string|null,result:ObjectValue){return this.db.transaction(()=>this.db.query("UPDATE operations SET result=? WHERE id=? AND status='uncertain' AND result IS ?").run(pythonJson(result,false),id,previous).changes===1).immediate();}
 async get(kind:string,identity:string){const row=this.db.query('SELECT data,checked_at FROM cloud_snapshots WHERE namespace=? AND kind=? AND identity=?').get(this.namespace,kind,identity) as {data:string;checked_at:string}|null;return row?{data:parsePythonJson(row.data) as ObjectValue,checked_at:row.checked_at}:null;}
 async put(kind:string,identity:string,data:ObjectValue){this.db.query("INSERT INTO cloud_snapshots VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now')) ON CONFLICT(namespace,kind,identity) DO UPDATE SET data=excluded.data,checked_at=excluded.checked_at").run(this.namespace,kind,identity,pythonJson(data,false));}
 async forget(sn:string,code:string){this.db.query("DELETE FROM cloud_snapshots WHERE namespace=? AND kind='app' AND identity=?").run(this.namespace,sn+':'+code);}
}
