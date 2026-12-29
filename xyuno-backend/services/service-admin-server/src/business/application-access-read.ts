import type {Principal} from '../ports/bootstrap.js';
import type {AccessFilter,ApplicationSkRepository,ApplicationSkStore,AppRow,DeviceRow} from '../ports/application-sk.js';
import { applicationConfigurations } from './application-sk-runtime.js';
import { ManagementFailure } from './errors.js';
/** Opt-in paging of the access view (PG13): `collection` selects one list, `limit` (default 50, 1-100) and `cursor` (last id of the previous page) page it.
 *  Optional narrowing, only read together with `collection` (alone they are ignored like any unknown query parameter, as before), applied in SQL together with the count: `q` (substring of name/id), `disabled` (0|1), `role` (accounts), `dealer_id` (applications, devices), `app_id` (devices), `ids` (comma separated, at most 100). */
export interface AccessPageQuery {collection:string|null;limit:string|null;cursor:string|null;q?:string|null;disabled?:string|null;role?:string|null;dealer_id?:string|null;app_id?:string|null;ids?:string|null}
const collections=['accounts','applications','devices'] as const;
const pageLimit={default:50,max:100};
const maxIds=100,maxIdLength=256,maxSearchLength=80;
const paginationError=(message:string)=>new ManagementFailure('invalid',message,'invalid_pagination');
const fieldError=(message:string)=>new ManagementFailure('invalid',message,'invalid_field');
const applicable:Record<string,readonly (typeof collections)[number][]>={role:['accounts'],dealer_id:['applications','devices'],app_id:['devices']};
function accessPage(query:AccessPageQuery):{collection:typeof collections[number];limit:number;cursor:string|null;filter:AccessFilter}{
    const collection=collections.find(name=>name===query.collection);
    if(!collection)throw paginationError('分页读取需要指定 collection 为 accounts、applications 或 devices。');
    let limit=pageLimit.default;
    if(query.limit){limit=/^\d{1,6}$/.test(query.limit)?Number(query.limit):0;if(limit<1||limit>pageLimit.max)throw paginationError(`每页条数必须为 1 至 ${pageLimit.max} 的整数。`);}
    if(query.cursor&&[...query.cursor].length>256)throw paginationError('分页位置不正确。');
    const filter:AccessFilter={},q=query.q?.trim();
    if(q){if([...q].length>maxSearchLength)throw fieldError(`搜索内容不能超过 ${maxSearchLength} 个字符。`);filter.q=q;}
    if(query.disabled){if(query.disabled!=='0'&&query.disabled!=='1')throw fieldError('disabled 只能是 0 或 1。');filter.disabled=query.disabled==='1';}
    for(const [name,key] of [['role','role'],['dealer_id','dealerId'],['app_id','appId']] as const){
        const value=query[name];if(!value)continue;
        if(!applicable[name]!.includes(collection))throw fieldError(`${name} 不适用于 ${collection}。`);
        if([...value].length>maxIdLength)throw fieldError(`${name} 过长。`);
        filter[key]=value;
    }
    if(filter.role!==undefined&&filter.role!=='dealer'&&filter.role!=='superadmin')throw fieldError('role 只能是 dealer 或 superadmin。');
    if(query.ids){
        const ids=query.ids.split(',');
        if(ids.length>maxIds||ids.some(id=>!id||[...id].length>maxIdLength))throw fieldError(`ids 最多 ${maxIds} 个，且每个为 1 至 ${maxIdLength} 个字符。`);
        filter.ids=ids;
    }
    return {collection,limit,cursor:query.cursor||null,filter};
}
// Per-row lookups are fetched once per kind for the whole listing instead of once per row.
async function projectApplications(db:ApplicationSkStore,apps:AppRow[]){
    const appIds=apps.map(app=>app.id);
    const appRoutes=await db.routesByApp(appIds,false),voiceRoutes=await db.routesByApp(appIds,true),deviceCounts=await db.deviceCounts(appIds);
    return apps.map(app=>{
        const config=JSON.parse(app.config),routes=(appRoutes.get(app.id)??[]).map(({app_id,...route})=>route);
        return {...app,config,device_count:deviceCounts.get(app.id)??0,routes,
            configurations:applicationConfigurations(app.id,config,routes,voiceRoutes.get(app.id)??[])};
    });
}
async function projectDevices(db:ApplicationSkStore,deviceRows:DeviceRow[]){
    const deviceKeys=await db.keysByOwner(deviceRows.map(device=>device.id),true);
    return deviceRows.map(device=>{
        const {deleted,...row}=device;
        return {...row,concurrency:1,overrides:JSON.parse(device.overrides),keys:deviceKeys.get(device.id)??[]};
    });
}
async function projectAccounts(db:ApplicationSkStore,accountRows:Record<string,unknown>[]){
    const accountIds=accountRows.map(account=>account.id as string);
    const plans=await db.plans(accountIds),accountKeys=await db.keysByOwner(accountIds,false);
    return accountRows.map(account=>({...account,plan:plans.get(account.id as string)??null,keys:accountKeys.get(account.id as string)??[]}));
}
export type FullAccess={accounts:Awaited<ReturnType<typeof projectAccounts>>;applications:Awaited<ReturnType<typeof projectApplications>>;devices:Awaited<ReturnType<typeof projectDevices>>};
export type AccessPageView={accounts?:FullAccess['accounts'];applications?:FullAccess['applications'];devices?:FullAccess['devices'];has_more:boolean;next_cursor:string|null;total:number};
function allowed(actor:Principal){
    if(!['superadmin','dealer'].includes(actor.role))throw new ManagementFailure('forbidden','设备不能调用管理接口。');
}
/** Shared access projection; reading accounts/apps/devices never needs SK decryption. */
export async function readApplicationAccess(repository:ApplicationSkRepository,actor:Principal):Promise<FullAccess>;
/** With a paging query the view lists one collection by id (PG13); without any of its parameters it is the full view above. */
export async function readApplicationAccess(repository:ApplicationSkRepository,actor:Principal,query:AccessPageQuery|undefined):Promise<FullAccess|AccessPageView>;
export async function readApplicationAccess(repository:ApplicationSkRepository,actor:Principal,query?:AccessPageQuery):Promise<FullAccess|AccessPageView>{
    allowed(actor);
    const paging=query&&(query.collection||query.limit||query.cursor)?accessPage(query):undefined;
    return repository.read(async db=>{
        const dealer=actor.role==='superadmin'?undefined:actor.id;
        if(paging){
            // One extra row tells whether another page follows; the rows come back in id order.
            const rows=paging.collection==='applications'?await db.listApps(dealer,{after:paging.cursor,limit:paging.limit+1,filter:paging.filter}):paging.collection==='devices'?await db.listDevices(dealer,{after:paging.cursor,limit:paging.limit+1,filter:paging.filter}):await db.listAccounts(dealer,{after:paging.cursor,limit:paging.limit+1,filter:paging.filter});
            const hasMore=rows.length>paging.limit,kept=rows.slice(0,paging.limit);
            const items=paging.collection==='applications'?await projectApplications(db,kept as AppRow[]):paging.collection==='devices'?await projectDevices(db,kept as DeviceRow[]):await projectAccounts(db,kept as Record<string,unknown>[]);
            const total=await db.countAccess(paging.collection,dealer,paging.filter);
            return {[paging.collection]:items,has_more:hasMore,next_cursor:hasMore?String(kept[kept.length-1]!.id):null,total} as AccessPageView;
        }
        const applications=await projectApplications(db,await db.listApps(dealer));
        const devices=await projectDevices(db,await db.listDevices(dealer));
        const accounts=await projectAccounts(db,await db.listAccounts(dealer));
        return {accounts,applications,devices};
    });
}
