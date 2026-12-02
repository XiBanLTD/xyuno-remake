import {operationSortFields} from '@xinyuzhou/contracts/operation-sort';
import type {Row} from '../../../live/infra/api';
import {DemoFailure,page} from './state';

export function operationPage(scope:string, rows:Row[],query:URLSearchParams) {
  const raw=query.get('sort');
  if(!raw || !Object.hasOwn(operationSortFields,scope)) return page(rows,query);
  const [field,dir,...rest]=raw.split(':');
  const fields=operationSortFields[scope];
  if(!Object.hasOwn(fields,field) || !['asc','desc'].includes(dir) || rest.length) throw new DemoFailure('排序字段或方向无效。');
  function value(row:Row) {
    if(field.endsWith('_bytes') && ['reviews','publications'].includes(scope)) return (row.size_summary as Row | undefined)?.[field];
    if(field==='name') return row.name || row.title || row.subject || (row.snapshot as Row|undefined)?.name;
    if(scope==='invite-policy') {
      if(field==='rule') return row.tenant_id;
      if(field==='status') return row.enabled;
    }
    if(scope==='registration-invites' && field==='state') return row.state==='deleted'?'deleted':row.used_by?'used':row.state;
    return row[field];
  }
  const sorted=[...rows].sort((a,b)=>{
    const x=value(a),y=value(b);
    if(x==null && y!=null) return 1;
    if(y==null && x!=null) return -1;
    const cmp=x==null || y==null ? 0 : fields[field]==='time' ? Date.parse(String(x))-Date.parse(String(y))
      : fields[field]==='number' ? Number(x)-Number(y) : String(x).localeCompare(String(y),'zh-CN');
    return (cmp || String(a.id ?? a.tenant_id).localeCompare(String(b.id ?? b.tenant_id))) * (dir==='asc'?1:-1);
  });
  return page(sorted,query);
}
