import { createContext, useContext, useState, type ReactNode } from 'react'
import { seed, type Database } from './data'
import type { RecordData } from './schema'
import { toast } from 'sonner'
const KEY='xyuno-business-demo-v1'
function read():Database {try{const stored=JSON.parse(localStorage.getItem(KEY)||'null'); const initial=seed(); if(stored&&Object.keys(initial).every(k=>Array.isArray(stored[k])&&stored[k].every((r:RecordData)=>r&&typeof r.id==='string'&&typeof r.status==='string')))return Object.fromEntries(Object.entries(stored as Database).map(([key,rows])=>[key,rows.map(row=>({...row,tenant:row.tenant==='\u5fc3宇宙'?'芯宇宙':row.tenant}))]))}catch{/* fresh demo */}return seed()}
type Store={db:Database; update:(module:string,ids:string[],patch:Record<string,string>)=>void; add:(module:string,rows:RecordData[])=>void; remove:(module:string,id:string)=>void; reset:()=>void}
const Context=createContext<Store|null>(null)
export function MockProvider({children}:{children:ReactNode}) {
 const [db,setDb]=useState(read)
 const commit=(fn:(prev:Database)=>Database)=>setDb(prev=>{const next=fn(prev);try{localStorage.setItem(KEY,JSON.stringify(next))}catch{toast.error('浏览器存储不可用，刷新后将恢复初始数据')}return next})
 return <Context.Provider value={{db,update:(m,ids,patch)=>commit(p=>({...p,[m]:p[m].map(r=>ids.includes(r.id)?{...r,...patch}:r)})),add:(m,rows)=>commit(p=>({...p,[m]:[...rows,...(p[m]||[])]})),remove:(m,id)=>commit(p=>({...p,[m]:p[m].filter(r=>r.id!==id)})),reset:()=>commit(()=>seed())}}>{children}</Context.Provider>
}
export function useMock(){const value=useContext(Context);if(!value)throw new Error('Missing mock provider');return value}
export function downloadFile(filename:string,text:string,type='text/plain;charset=utf-8'){const url=URL.createObjectURL(new Blob(['\ufeff'+text],{type}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
export function exportCsv(rows:RecordData[],columns:[string,string][]){const cell=(s:string)=>`"${(/^[=+@\-\t\r]/.test(s)?"'":'')+s.replaceAll('"','""')}"`;downloadFile('芯宇宙-账号.csv',[columns.map(([,label])=>cell(label)).join(','),...rows.map(r=>columns.map(([key])=>cell(r[key]||'')).join(','))].join('\r\n'),'text/csv;charset=utf-8')}
