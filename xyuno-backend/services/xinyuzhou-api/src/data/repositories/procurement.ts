import type { Database } from '../database.js';
import type { BalanceReading, PurchaseAccount, PurchaseRepository, PurchaseResult } from '../../business/ports/procurement.js';

export class PgProcurement implements PurchaseRepository {
    constructor(private db: Pick<Database,'query'>, private billing: string) {
        if(!/^[a-z][a-z0-9_]{0,62}$/.test(billing)) throw Error('Invalid billing schema');
    }
    async accounts() {
        return (await this.db.query(`SELECT a.id,a.name,a.vendor,a.unit,a.threshold,a.revision,
          ARRAY(SELECT provider_id FROM procurement_connections WHERE account_id=a.id ORDER BY provider_id) AS connections,
          (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.model) FROM
           (SELECT DISTINCT ON(model) model,input_rate,cached_rate,output_rate,call_rate,effective_at
            FROM procurement_rates WHERE account_id=a.id ORDER BY model,effective_at DESC,id DESC) r) AS rates
          FROM procurement_accounts a ORDER BY a.id`)).rows;
    }
    async account(id: string) {return (await this.db.query<PurchaseAccount>('SELECT id,name,vendor,unit,revision FROM procurement_accounts WHERE id=$1',[id])).rows[0];}
    async create(id:string,name:string,vendor:string,unit:string,threshold:string) {
        return !!(await this.db.query('INSERT INTO procurement_accounts(id,name,vendor,unit,threshold) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[id,name,vendor,unit,threshold])).rowCount;
    }
    async threshold(id:string,value:string,revision:number) {
        return !!(await this.db.query('UPDATE procurement_accounts SET threshold=$2,revision=revision+1 WHERE id=$1 AND revision=$3',[id,value,revision])).rowCount;
    }
    async link(id:string,provider:string) {
        return !!(await this.db.query(`INSERT INTO procurement_connections(account_id,provider_id)
          SELECT $1,id FROM model_providers WHERE id=$2 ON CONFLICT(provider_id) DO UPDATE SET account_id=excluded.account_id
          WHERE procurement_connections.account_id=excluded.account_id`,[id,provider])).rowCount;
    }
    async rate(id:string,model:string,prices:string[]) {
        await this.db.query('INSERT INTO procurement_rates(account_id,model,input_rate,cached_rate,output_rate,call_rate) VALUES($1,$2,$3,$4,$5,$6)',[id,model,...prices]);
    }
    async bill(id:string,day:string,ref:string,amount:string) {
        // Serialize imports for the account. A reused reference and an overlapping day are distinct conflicts.
        await this.db.query('SELECT id FROM procurement_accounts WHERE id=$1 FOR UPDATE',[id]);
        const inserted=await this.db.query('INSERT INTO procurement_bills VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[id,day,ref,amount]);
        return !!inserted.rowCount || !!(await this.db.query('SELECT 1 FROM procurement_bills WHERE account_id=$1 AND day=$2 AND reference=$3 AND amount=$4',[id,day,ref,amount])).rowCount;
    }
    async balance(id:string,ref:string,v:BalanceReading,at:string,source:string) {
        const result=await this.db.query(`INSERT INTO procurement_balances(account_id,reference,balance,observed_at,source,paid,granted,available)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,[id,ref,v.balance,at,source,v.paid,v.granted,v.available]);
        return !!result.rowCount || !!(await this.db.query('SELECT 1 FROM procurement_balances WHERE account_id=$1 AND reference=$2 AND balance=$3 AND observed_at=$4 AND source=$5',[id,ref,v.balance,at,source])).rowCount;
    }
    async claim(id:string,op:string) {
        const previous=await this.db.query<{sync_id:string}>(`SELECT sync_id FROM procurement_accounts
          WHERE id=$1 AND sync_state='running' AND attempted_at<now()-interval '1 minute' FOR UPDATE`,[id]);
        if(previous.rows.length) await this.db.query(`UPDATE procurement_operations SET result=$2 WHERE id=$1 AND result->>'status'='running'`,
          [previous.rows[0].sync_id,{status:'failed',message:'余额同步已超时，保留最近一次确认余额。'}]);
        const claimed=await this.db.query(`UPDATE procurement_accounts SET sync_id=$2,sync_state='running',attempted_at=clock_timestamp()
          WHERE id=$1 AND (sync_state<>'running' OR attempted_at<now()-interval '1 minute')`,[id,op]);
        return !!claimed.rowCount;
    }
    async secret(id:string) {return (await this.db.query<{credential:string}>(`SELECT p.credential FROM procurement_connections k
        JOIN model_providers p ON p.id=k.provider_id WHERE k.account_id=$1 AND p.enabled AND p.base_url IN ('https://api.deepseek.com','https://api.deepseek.com/v1') ORDER BY p.id LIMIT 1`,[id])).rows[0]?.credential;}
    async finishSync(id:string,op:string,success:boolean) {return !!(await this.db.query("UPDATE procurement_accounts SET sync_state=$3 WHERE id=$1 AND sync_id=$2",[id,op,success?'synced':'failed'])).rowCount;}
    async due(){return (await this.db.query<{id:string}>(`SELECT id FROM procurement_accounts WHERE vendor='deepseek'
        AND EXISTS(SELECT 1 FROM procurement_connections WHERE account_id=procurement_accounts.id)
        AND (attempted_at IS NULL OR attempted_at<now()-interval '15 minutes')
        ORDER BY attempted_at NULLS FIRST,id LIMIT 8`)).rows.map(r=>r.id);}
    async lock(id:string){await this.db.query("SELECT pg_advisory_xact_lock(hashtextextended('procurement:'||$1,0))",[id]);}
    async operation(id:string){return (await this.db.query<{fingerprint:string;result:PurchaseResult}>('SELECT fingerprint,result FROM procurement_operations WHERE id=$1',[id])).rows[0];}
    async saveOperation(id:string,fp:string,result:PurchaseResult){await this.db.query(`INSERT INTO procurement_operations VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET result=excluded.result`,[id,fp,result]);}

    async report(day:string) {
        // Comparison grain: one account, one Asia/Shanghai calendar day, one settlement unit.
        return (await this.db.query(`WITH bounds AS (
          SELECT $1::date::timestamp AT TIME ZONE 'Asia/Shanghai' AS lo,($1::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai' AS hi
        ), measured AS (
          SELECT c.account_id,r.input_rate,r.output_rate,r.cached_rate,
              coalesce(e.observed_usage,e.response->'usage') AS u
          FROM procurement_calls c JOIN provider_executions e ON e.account_id=c.user_account AND e.request_id=c.request_id
          LEFT JOIN procurement_rates r ON r.id=c.rate_id CROSS JOIN bounds
          WHERE c.started_at>=lo AND c.started_at<hi
        ), costs AS (
          SELECT account_id,CASE WHEN u->>'prompt_tokens' IS NOT NULL AND u->>'completion_tokens' IS NOT NULL
              AND (cached_rate=input_rate OR u->>'cached_tokens' IS NOT NULL)
            THEN ((u->>'prompt_tokens')::numeric*input_rate + (u->>'completion_tokens')::numeric*output_rate
              + coalesce((u->>'cached_tokens')::numeric,0)*(cached_rate-input_rate))/1000000 END AS cost
          FROM measured
          UNION ALL
          SELECT a.id,CASE WHEN e.status='settled' THEN r.call_rate END
          FROM procurement_accounts a CROSS JOIN bounds JOIN ${this.billing}.executions e ON e.model='qwen3.7-plus'
            AND e.created_at>=lo AND e.created_at<hi
          LEFT JOIN LATERAL (SELECT call_rate FROM procurement_rates WHERE account_id=a.id AND model=e.model
            AND effective_at<=e.created_at ORDER BY effective_at DESC,id DESC LIMIT 1) r ON true
          WHERE a.vendor='lingxin' AND e.created_at>=a.created_at
        ), totals AS (
          SELECT account_id,count(*) AS calls,count(*)-count(cost) AS unpriced,sum(cost) AS estimate FROM costs GROUP BY account_id
        )
        SELECT a.id,a.name,a.vendor,a.unit,a.threshold,a.revision,b.balance,b.paid,b.granted,b.available,b.source,b.reference AS balance_reference,
          b.observed_at,a.attempted_at,a.sync_state,
          CASE WHEN b.balance IS NULL THEN '未确认' WHEN b.balance<=a.threshold OR b.available=false THEN '低余额' ELSE '正常' END AS alert,
          CASE WHEN a.sync_state='failed' THEN '同步失败' WHEN b.balance IS NULL THEN '无快照'
               WHEN b.observed_at<now()-interval '24 hours' THEN '已过期' ELSE '已确认' END AS freshness,
          coalesce(t.calls,0) AS calls,coalesce(t.unpriced,0) AS unpriced,
          CASE WHEN t.calls IS NULL THEN 0 ELSE round(t.estimate,8) END AS estimate,
          bill.reference AS bill_reference,bill.amount AS billed,
          CASE WHEN coalesce(t.unpriced,0)=0 THEN round(bill.amount-coalesce(t.estimate,0),8) END AS difference
        FROM procurement_accounts a LEFT JOIN totals t ON t.account_id=a.id
        LEFT JOIN procurement_bills bill ON bill.account_id=a.id AND bill.day=$1::date
        LEFT JOIN LATERAL (SELECT * FROM procurement_balances WHERE account_id=a.id
          ORDER BY observed_at DESC,recorded_at DESC LIMIT 1) b ON true ORDER BY a.id`,[day])).rows;
    }
}
