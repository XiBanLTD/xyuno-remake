import type {Row} from '../../../live/infra/api'

export interface DemoDb { tables: Record<string, Row[]> }
export interface DemoContext {
  db:DemoDb; token:string; segments:string[]; query:URLSearchParams
  method:string; body:Row; operationKey:string
}
const storageKey='xyuno:business-admin:local-demo:v1'
export function demoDatabase():DemoDb {
  const raw=localStorage.getItem(storageKey)
  return raw ? JSON.parse(raw) : {tables:{}}
}
export function persistDemo(db:DemoDb) {localStorage.setItem(storageKey,JSON.stringify(db))}
export function resetDemo(){localStorage.removeItem(storageKey)}
export class DemoFailure extends Error {
  constructor(message:string,readonly status=400,readonly code='demo_invalid'){super(message)}
}
export function page(items:Row[],query:URLSearchParams):Row {
  const cursor=Number(query.get('cursor')||0)
  const limit=Number(query.get('limit')||20)
  if(!Number.isInteger(cursor)||cursor<0||!Number.isInteger(limit)||limit<1)throw new DemoFailure('分页参数无效。')
  return {items:items.slice(cursor,cursor+limit),total:items.length,next_cursor:cursor+limit<items.length?String(cursor+limit):null}
}
