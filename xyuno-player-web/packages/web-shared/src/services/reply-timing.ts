// Local, per-tab, opt-in. Do not forward timings, DOM, request IDs or text.
type Stage = 'send'|'lock'|'read'|'line'|'dispatch'|'panel'|'body'|'layout'|'visible'|'terminal'|'save'|'finish';
let active: { key:string; start:number; rows:Partial<Record<Stage,number[]>> } | undefined;
export function startTiming(key:string) {
  active = undefined;
  try {
    if (!['localhost','127.0.0.1','[::1]'].includes(location.hostname) ||
        sessionStorage.getItem('xyuno.reply.timing') !== '1') return;
    active = {key,start:performance.now(),rows:{}};
    markReply(key,'send');
  } catch { /* Storage or diagnostics may be disabled. */ }
}
export const tracingReply = (key?:string) => !!active && active.key===key;
export function markReply(key:string|undefined, stage:Stage, size=0) {
  if (!active || active.key!==key) return;
  const ms=Math.round(performance.now()-active.start);
  const row=active.rows[stage] ??= [ms,ms,0,0,0];
  if (stage==='layout' && size<=row[4]) return;
  row[2]=Math.max(row[2],ms-row[1]);
  row[1]=ms; row[3]++; row[4]=size;
  if (stage==='finish') {
    const {rows}=active;
    active=undefined;
    void crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)).then(buf=>{
      const ref=Array.from(new Uint8Array(buf,0,8),x=>x.toString(16).padStart(2,'0')).join('');
      console.info(JSON.stringify({event:'reply.timing',ref,rows}));
    }).catch(()=>{});
  }
}
