import {ManagementFailure} from './errors.js';
const bad=(message:string):never=>{throw new ManagementFailure('invalid',message)};
/** Python json.dumps(..., ensure_ascii=False) separators, including nested strings. */
export function applicationJson(value:unknown):string {
 if(typeof value==='bigint')return value.toString();
 if(value instanceof Number){const n=value.valueOf();return Number.isInteger(n)?n.toString()+'.0':JSON.stringify(n);}
 if(Array.isArray(value))return '['+value.map(applicationJson).join(', ')+']';
 if(value&&typeof value==='object')return '{'+Object.entries(value).map(([key,item])=>JSON.stringify(key)+': '+applicationJson(item)).join(', ')+'}';
 return JSON.stringify(value);
}
const strip=(value:string)=>value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu,'');
export function applicationName(v:unknown):string {if(typeof v!=='string'||[...strip(v)].length<1||[...strip(v)].length>80)return bad('名称应为 1～80 个字符。');return strip(v);}
export function applicationNumber(v:unknown,max=1000000):number{if(typeof v!=='number'||!Number.isInteger(v)||v<0||v>max)return bad('额度或有效期数值不正确。');return v;}
export function applicationBoolean(v:unknown):number{if(typeof v!=='boolean')return bad('启停标记必须是布尔值。');return +v;}
export function applicationConfig(v:unknown,device=false):Record<string,unknown>{
 const allowed=device?['timbre_code']:['instructions','timbre_code','voice_codes','profile_enabled','llm_variable','prologue','enable_search'];
 if(!v||typeof v!=='object'||Array.isArray(v)||v instanceof Number||Object.keys(v).some(k=>!allowed.includes(k)))return bad('设备仅可覆盖音色；应用支持提示词、自定义变量、音色、开场白、联网搜索和画像开关。');
 for(const [k,x] of Object.entries(v)){
 if(k==='profile_enabled'||k==='enable_search'){if(typeof x!=='boolean')bad('开关必须是布尔值。');}
 else if(k==='voice_codes'){if(!Array.isArray(x)||x.length>1000||x.some(c=>typeof c!=='string'||!c||[...c].length>256||c.includes('\0')))bad('可选音色须为不超过 1000 项的音色 Code 列表。');if(new Set(x as unknown[]).size!==(x as unknown[]).length)bad('可选音色不能重复。');}
 else if(k==='llm_variable'){if(!x||typeof x!=='object'||Array.isArray(x)||x instanceof Number||[...applicationJson(x)].length>10000)bad('自定义变量须为 JSON 对象，长度不超过 10000 字符。');}
 else if(typeof x!=='string'||x.includes('\0')||[...x].length>(k==='instructions'?8000:k==='prologue'?4000:256))bad('配置字段类型或长度不正确。');
 }return v as Record<string,unknown>;
}
export function applicationVoices(v:Record<string,unknown>):string[]{return [...new Set([v.timbre_code,...(v.voice_codes as string[]??[])].filter(Boolean))] as string[];}
