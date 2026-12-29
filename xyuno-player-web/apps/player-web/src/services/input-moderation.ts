import { signedRpc, type AliCredentials } from '../../../../packages/contracts/runtime/aliyun-rpc.mjs';

const service = 'llm_response_moderation';
const segmentLimit = 5000;

type Token = AliCredentials & {SecurityToken:string; Expiration:string};
type Result = {RiskWords?:string; Riskwords?:string; CustomizedHit?:{Keywords?:string}[]; Label?:string; Description?:string; Confidence?:number; RiskPositions?:{StartPos:number;EndPos:number}[]};
type Segment = {start:number; length:number; http?:number; code?:number|string; requestId?:string;
  riskLevel?:string; labels?:{label?:string;description?:string;confidence?:number;positions?:number[][]}[]; failure?:string};
type Report = {mode:'short-words'; id:string; service:typeof service; segments:Segment[]};
// Report only code-point offsets. The matched words stay in the browser.
function locateWords(content:string, hit:Result): number[][] {
  const sources = [hit.RiskWords, hit.Riskwords, ...(hit.CustomizedHit || []).map(x => x.Keywords)];
  const words = new Set(sources.flatMap(value => (value || '').split(/[,，]/)).map(w => w.trim()).filter(Boolean));
  const chars = Array.from(content);
  const offsets = new Map<number,number>();
  let units = 0;
  for (const [index,char] of chars.entries()) { offsets.set(units,index); units += char.length; }
  offsets.set(units,chars.length);
  const positions:number[][] = [];
  for (const word of words) {
    let at = content.indexOf(word);
    if (at < 0) return [];
    while (at >= 0) {
      const start = offsets.get(at), end = offsets.get(at + word.length);
      if (start === undefined || end === undefined) return [];
      positions.push([start,end]);
      at = content.indexOf(word,at + 1);
    }
  }
  return positions;
}
export function inputModerator(readToken:()=>Promise<Token>, report:(value:Report)=>Promise<{outcome:string;hits?:string[];replacements?:{start:number;end:number;text:string}[]}>) {
  let current:Token|undefined, pending:Promise<Token>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let stopped = false;
  function refresh() {
    if (!pending) pending = readToken().then(token => {
      if (!token.SecurityToken || !(Date.parse(token.Expiration)>Date.now()+30000)) throw new Error('检测授权暂时不可用。');
      if (!stopped) {
        current = token;
        clearTimeout(timer);
        timer = setTimeout(()=>void refresh().catch(()=>{}), Math.max(1000,Date.parse(token.Expiration)-Date.now()-90000));
      }
      return token;
    }).finally(()=>{pending=undefined});
    return pending;
  }
  return {
    stop() { stopped=true; clearTimeout(timer); current=undefined; },
    async check(text:string, onReplacement?:(hits:true|string[])=>void) {
      if (!text.trim()) return text;
      const chars = Array.from(text);
      const segments:Segment[] = [];
      let token:Token | undefined;
      try {
        token = current && Date.parse(current.Expiration)>Date.now()+30000 ? current : await refresh();
      } catch {
        segments.push({start:0,length:Math.min(chars.length,segmentLimit),failure:'token'});
      }
      if (token) {
        for (let start=0; start<chars.length; start+=segmentLimit) {
          const content = chars.slice(start,start+segmentLimit).join('');
          const part:Segment = {start,length:Math.min(segmentLimit,chars.length-start)};
          segments.push(part);
          try {
            const res = await signedRpc('green-cip.cn-beijing.aliyuncs.com','TextModerationPlus','2022-03-02',{
              Service:service,ServiceParameters:JSON.stringify({content}),
            },token);
            part.http = res.status;
            const result = await res.json();
            part.code = result.Code;
            part.requestId = result.RequestId;
            const data = result.Data;
            if (!res.ok || result.Code!==200) part.failure = 'provider';
            else if (!['none','low','medium','high'].includes(data?.RiskLevel)) part.failure = 'invalid_response';
            else {
              part.riskLevel = data.RiskLevel;
              part.labels = (data.Result || []).map((v:Result)=>({
                label:v.Label,description:v.Description,confidence:v.Confidence,
                positions:locateWords(content, v),
              }));
            }
          } catch { part.failure = part.http ? 'invalid_response' : 'transport'; }
        }
      }
      if (stopped) throw new Error('检测会话已结束。');
      const decision = await report({mode:'short-words',id:crypto.randomUUID(),service,segments});
      if (segments.some(s=>s.failure)) throw new Error('检测服务暂时不可用。');
      if (decision.outcome==='allowed') return text;
      if (decision.outcome!=='replaced' || !decision.replacements?.length)
        throw Object.assign(new Error('哎呀被拒绝了~建议老师换种说法哟~'),{code:'content_rejected'});
      const parts:string[]=[];
      let offset=0;
      for (const {start,end,text:replacement} of decision.replacements) {
        if (!Number.isInteger(start) || !Number.isInteger(end) || start<offset || end<=start || end>chars.length || !replacement)
          throw new Error('检测替换范围无效。');
        parts.push(chars.slice(offset,start).join(''),replacement);
        offset=end;
      }
      onReplacement?.(decision.hits?.length ? decision.hits : true);
      return parts.join('')+chars.slice(offset).join('');
    },
  };
}
