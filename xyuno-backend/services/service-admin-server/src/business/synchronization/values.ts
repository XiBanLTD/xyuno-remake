import { ManagementFailure } from '../errors.js';
import {randomUUID} from 'node:crypto';
import type { ObjectValue } from '../../ports/synchronization.js';
export function object(value:unknown):value is ObjectValue { return value!==null&&typeof value==='object'&&!Array.isArray(value)&&!(value instanceof Number); }
export function fail(kind:ConstructorParameters<typeof ManagementFailure>[0],message:string):never { throw new ManagementFailure(kind,message); }
export function parsePythonJson(text:string):unknown {
 const marker=randomUUID(),special=new Map<string,number>();
 const source=text.replace(/"(?:\\.|[^"\\])*"|-Infinity|Infinity|NaN/g,token=>{if(token.startsWith('"'))return token;const key=marker+':'+special.size;special.set(key,token==='NaN'?NaN:token==='Infinity'?Infinity:-Infinity);return JSON.stringify(key);});
 const parse=JSON.parse as (source:string,reviver:(key:string,value:unknown,context?:{source?:string})=>unknown)=>unknown;
 return parse(source,(_key,value,context)=>{if(typeof value==='string'&&special.has(value))return new Number(special.get(value));if(typeof value!=='number'||!context?.source)return value;if(!/^-?\d+$/.test(context.source))return new Number(value);return Number.isSafeInteger(value)?value:BigInt(context.source);});
}
/** Python numeric equality also considers integer/float/bool equivalents inside dicts. */
export function pythonEqual(left:unknown,right:unknown):boolean {
 if(left===undefined)left=null;if(right===undefined)right=null;if(left instanceof Number)left=left.valueOf();if(right instanceof Number)right=right.valueOf();
 const numeric=(v:unknown)=>['number','bigint','boolean'].includes(typeof v);
 if(numeric(left)&&numeric(right)){if(typeof left==='boolean')left=Number(left);if(typeof right==='boolean')right=Number(right);if(typeof left==='bigint'&&typeof right==='number')return Number.isInteger(right)&&left===BigInt(right);if(typeof right==='bigint'&&typeof left==='number')return Number.isInteger(left)&&right===BigInt(left);return left===right;}
 if(Array.isArray(left)||Array.isArray(right))return Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((v,i)=>pythonEqual(v,right[i]));
 if(object(left)||object(right))return object(left)&&object(right)&&Object.keys(left).length===Object.keys(right).length&&Object.keys(left).every(k=>k in right&&pythonEqual(left[k],right[k]));return left===right;
}
/** Python json.dumps spacing/order used by the existing durable fingerprints. */
export function pythonJson(value:unknown,sort=true,ascii=false,compact=false):string {
 const comma=compact?',':', ',colon=compact?':':': ';
 const encode=(v:unknown):string=>{
  if(v===null||v===undefined)return 'null';
  if(typeof v==='bigint')return String(v);
  if(typeof v==='number'||v instanceof Number){const n=Number(v),floating=v instanceof Number||!Number.isInteger(n);if(Number.isNaN(n))return 'NaN';if(!Number.isFinite(n))return n<0?'-Infinity':'Infinity';if(!floating)return String(n);if(Object.is(n,-0))return '-0.0';const absolute=Math.abs(n);if(absolute!==0&&(absolute<1e-4||absolute>=1e16)){const [mantissa,exponent]=n.toExponential().split('e');const e=Number(exponent);return mantissa+'e'+(e<0?'-':'+')+String(Math.abs(e)).padStart(2,'0');}const raw=String(n);return raw.includes('.')?raw:raw+'.0';}
  if(Array.isArray(v))return '['+v.map(encode).join(comma)+']';
  if(object(v)){const keys=Object.keys(v);if(sort)keys.sort((a,b)=>{const x=Array.from(a,c=>c.codePointAt(0)!),y=Array.from(b,c=>c.codePointAt(0)!);for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]!-y[i]!;return x.length-y.length;});return '{'+keys.map(k=>encode(k)+colon+encode(v[k])).join(comma)+'}';}
  const text=JSON.stringify(v);return ascii?text.replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')):text;
 };return encode(value);
}
export function appFields(body:ObjectValue,create=false):ObjectValue {
 const fields='fields' in body?body.fields:{};
 if(!object(fields))fail('invalid','应用配置必须是对象。');
 if(Object.keys(fields).some(k=>!['timbre_code','prologue','enable_search','llm_variable',...(create?[]:['name'])].includes(k)))fail('invalid','包含不支持的应用配置。');
 for(const [key,value] of Object.entries(fields)){
  if(key==='enable_search'){if(typeof value!=='boolean')fail('invalid','联网搜索必须为布尔值。');}
  else if(key==='llm_variable'){if(!object(value)||Array.from(pythonJson(value,false)).length>10000)fail('invalid','自定义变量须为 JSON 对象，长度不超过 10000 字符。');}
  else if(typeof value!=='string'||Array.from(value).length>(key==='prologue'?4000:256))fail('invalid','应用字段格式或长度不正确。');
 }return fields;
}
export function summary(reply:ObjectValue):ObjectValue {
 const keys=['name','owner_type','ai_app_code','timbre_code','tts_model','enable_search'];
 const pick=(value:ObjectValue,extra:string[]=[])=>Object.fromEntries([...keys,...extra].filter(k=>k in value).map(k=>[k,value[k]]));
 return {success:reply.success??null,code:reply.code??null,request_id:reply.request_id??null,data:Array.isArray(reply.data)?reply.data.map((r:unknown)=>object(r)?pick(r):{}):object(reply.data)?pick(reply.data,['prologue','llm_variable']):reply.data??null,...(Array.isArray(reply.data)&&'total_count'in reply?{total_count:reply.total_count}:{})};
}
export class UpstreamManagementError extends Error {constructor(readonly uncertainWrite:boolean,readonly code:string|null=null,readonly requestId:string|null=null,message='Upstream management request failed'){super(message);}}
