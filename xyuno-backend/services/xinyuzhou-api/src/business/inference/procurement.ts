import { randomUUID } from 'node:crypto';
import { fields, methodNotAllowed, requireValue, text } from '../rules.js';
import { fingerprint } from '../idempotency/mutation.js';
import type { PurchaseRepository, PurchaseUnit, PurchaseResult, BalanceReading } from '../ports/procurement.js';

const validAmount = (value: unknown, signed = false) => {
    const n = String(value ?? '');
    requireValue((signed ? /^-?\d{1,16}(\.\d{1,8})?$/ : /^\d{1,16}(\.\d{1,8})?$/).test(n), 'invalid_amount', '请输入最多八位小数的金额或数量。');
    return n;
};
function day(value: unknown) {
    const d = String(value);
    requireValue(/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d), 'invalid_day', '账期日期无效。');
    return d;
}
export class Procurement {
    constructor(private unit: PurchaseUnit, private readBalance: (secret: string, unit: string) => Promise<BalanceReading>) {}
    async handle(parts: string[], method: string, body: unknown, query: {get(key: string): string | null}, operation?: string) {
        const [resource,id,action] = parts;
        if (resource === 'supplier-costs' && parts.length === 1 && method === 'GET') {
            const date = day(query.get('day') || new Date(Date.now()+8*3600000).toISOString().slice(0,10));
            return { day: date, items: await this.unit.read.report(date) };
        }
        requireValue(resource === 'procurement','not_found','接口不存在。','missing');
        if (method === 'GET' && parts.length===1) return {items:await this.unit.read.accounts()};
        if (method === 'GET' && id === 'operations' && action && parts.length === 3) {
            const op = await this.unit.read.operation(action);
            requireValue(op,'not_found','未找到已确认的操作结果。','missing');
            return op.result;
        }
        if(!(method==='POST' && parts.length<=3)) methodNotAllowed(['GET','POST'],'不支持此操作。');
        requireValue(operation && /^[a-zA-Z0-9_.:-]{8,160}$/.test(operation),'invalid_request_id','写操作需要稳定请求编号。');
        const fp=fingerprint({parts,body});
        if(action==='sync') return this.sync(id,operation,fp);
        return this.unit.transaction(async repo => {
            await repo.lock(operation);
            const old = await repo.operation(operation);
            if(old) {
                requireValue(old.fingerprint===fp,'idempotency_conflict','操作编号已用于其他输入。','conflict');
                return old.result;
            }
            if(!id) {
                fields(body,['id','name','vendor','unit','threshold']);
                const key=text(body.id,'id',100,true);
                requireValue(/^[A-Za-z0-9_-]+$/.test(key) && key!=='operations','invalid_id','采购账户编号无效。');
                const vendor = body.vendor === 'ali-lingxin' ? 'lingxin' : String(body.vendor);
                requireValue(['qwen','deepseek','lingxin','kimi'].includes(vendor),'invalid_vendor','请选择供应商。');
                requireValue(['CNY','USD','次'].includes(String(body.unit)) && (body.unit!=='次'||vendor==='lingxin'),'invalid_unit','请选择适用单位。');
                requireValue(await repo.create(key,text(body.name,'name',100,true),vendor,String(body.unit),validAmount(body.threshold)), 'account_exists','该编号或灵芯网关已有采购账户。','conflict');
            } else {
                const account=await repo.account(id);
                requireValue(account,'not_found','采购账户不存在。','missing');
                await this.change(repo,id,account.vendor,action,body);
            }
            const result={status:'completed'};
            await repo.saveOperation(operation,fp,result);
            return result;
        });
    }
    private async change(repo: PurchaseRepository,id: string,vendor: string,action: string,body: unknown) {
        switch(action) {
        case 'threshold':
            fields(body,['threshold','revision']);
            requireValue(Number.isSafeInteger(body.revision),'revision_required','请提供设置版本。');
            requireValue(await repo.threshold(id,validAmount(body.threshold),Number(body.revision)), 'revision_conflict','设置已更新，请刷新。','conflict');
            break;
        case 'connections':
            fields(body,['provider_id']);
            requireValue(vendor!=='lingxin' && await repo.link(id,text(body.provider_id,'provider_id',120,true)), 'invalid_connection','连接不存在或已属于其他采购账户。','conflict');
            break;
        case 'rates':
            fields(body,['model','input_rate','cached_rate','output_rate','call_rate']);
            { const model=text(body.model,'model',120,true);
              requireValue(vendor!=='lingxin'||model==='qwen3.7-plus','invalid_model','灵芯按保留模型配置。');
              const prices=vendor==='lingxin'?['0','0','0',validAmount(body.call_rate)]:
                [validAmount(body.input_rate),validAmount(body.cached_rate),validAmount(body.output_rate),'0'];
              await repo.rate(id,model,prices); }
            break;
        case 'bill-import': {
            fields(body,['csv']);
            const csv=text(body.csv,'csv',128000,true).replace(/^\uFEFF/,'').trimEnd();
            const [header,...lines]=csv.split(/\r?\n/);
            requireValue(header==='day,reference,amount' && lines.length>0 && lines.length<=366,'invalid_csv','表头应为 day,reference,amount，每次导入 1–366 个日结总额。');
            for(const line of lines) {
                const row=/^(\d{4}-\d{2}-\d{2}),(?:"((?:[^"]|"")*)"|([^",]+)),([\d.]+)$/.exec(line);
                requireValue(row,'invalid_csv','账单行格式无效。');
                const ref=text(row[2]?.replace(/""/g,'"') ?? row[3],'reference',180,true);
                requireValue(await repo.bill(id,day(row[1]),ref,validAmount(row[4])), 'bill_conflict','账期或单据存在冲突，整批未导入。','conflict');
            }
            break;
        }
        case 'bills':
            fields(body,['day','reference','amount']);
            requireValue(await repo.bill(id,day(body.day),text(body.reference,'reference',180,true),validAmount(body.amount)), 'bill_conflict','该账户的账期或单据已有不同记录。','conflict');
            break;
        case 'balance':
            fields(body,['reference','balance','observed_at']);
            {const ms=Date.parse(String(body.observed_at));
             requireValue(Number.isFinite(ms)&&ms<=Date.now(),'invalid_date','余额确认时间无效。');
             requireValue(await repo.balance(id,text(body.reference,'reference',180,true),{balance:validAmount(body.balance,true)},new Date(ms).toISOString(),'manual'),'balance_conflict','凭据编号已对应不同余额记录。','conflict');}
            break;
        default: requireValue(false,'not_found','接口不存在。','missing');
        }
    }
    async sync(id: string, op: string, fp: string): Promise<PurchaseResult> {
        const start=await this.unit.transaction(async repo=>{
            await repo.lock(op);
            const old=await repo.operation(op);
            if(old) {
                requireValue(old.fingerprint===fp,'idempotency_conflict','操作编号冲突。','conflict');
                return {result:old.result};
            }
            const account=await repo.account(id);
            requireValue(account?.vendor==='deepseek','unsupported_sync','该账户使用手工确认余额。');
            requireValue(await repo.claim(id,op),'sync_in_progress','该账户正在同步。','conflict');
            await repo.saveOperation(op,fp,{status:'running'});
            return {unit:account.unit,secret:await repo.secret(id)};
        });
        if(start.result) return start.result;
        let reading: BalanceReading | undefined;
        if(start.secret) try {reading=await this.readBalance(start.secret,start.unit!);} catch { /* keep last confirmed balance */ }
        return this.unit.transaction(async repo=>{
            const current=await repo.finishSync(id,op,!!reading);
            if(current && reading) await repo.balance(id,op,reading,new Date().toISOString(),'deepseek');
            const result={status:current && reading?'completed':'failed',message:current && reading?'余额已同步。':'同步失败，保留最近一次确认余额。'};
            await repo.saveOperation(op,fp,result);
            return result;
        });
    }
    async syncDue() {
        for(const id of await this.unit.read.due()) await this.sync(id,randomUUID(),fingerprint({scheduled:id})).catch(()=>{});
    }
}
