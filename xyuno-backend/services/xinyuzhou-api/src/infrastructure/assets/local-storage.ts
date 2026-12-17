import type { IncomingMessage, ServerResponse } from 'node:http';
// Explicit opt-in local development storage. Uses private disk objects and
// short-lived signed reads; no cloud credentials or external requests.
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
export function localAssetStorage({directory, origin, secret}: {directory:string;origin:string;secret:string}) {
  const url = new URL(origin);
  if (!isAbsolute(directory) || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' || url.search || url.hash || url.username || secret.length < 32)
    throw Error('Local assets require an absolute directory, loopback origin and private signing key');
  const object = (key:string) => {
    if (!/^webapp2-assets\/asset_[a-f0-9-]{36}\.(?:webp|wav)$/.test(key)) throw Error('Invalid asset object key');
    return directory + '/' + key.slice('webapp2-assets/'.length);
  };
  const signature = (key:string, expires:string) => createHmac('sha256', secret).update(`${key}\n${expires}`).digest('hex');
  return {
    async put(key:string, bytes:Uint8Array) { const path=object(key); await mkdir(directory,{recursive:true,mode:0o700}); await writeFile(path,bytes,{mode:0o600}); },
    async read(key:string) { return readFile(object(key)); },
    async delete(key:string) { try { await unlink(object(key)); } catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; } },
    async sign(key:string) { object(key); const expires=String(Math.floor(Date.now()/1000)+300); return `${url.origin}/local-private-assets/${key.slice('webapp2-assets/'.length)}?expires=${expires}&signature=${signature(key,expires)}`; },
    async serve(req:IncomingMessage,res:ServerResponse) {
      const request=new URL(req.url ?? "/",url.origin);
      if (!request.pathname.startsWith('/local-private-assets/')) return false;
      const fail=(status:number)=>{res.writeHead(status,{'cache-control':'no-store'});res.end();return true;};
      if(req.method!=='GET') return fail(405);
      const key='webapp2-assets/'+request.pathname.slice('/local-private-assets/'.length), expires=request.searchParams.get('expires'), supplied=request.searchParams.get('signature');
      if(!/^\d{10}$/.test(expires||'') || Number(expires)<Math.floor(Date.now()/1000) || Number(expires)>Math.floor(Date.now()/1000)+300 || !expires || !supplied || !/^[a-f0-9]{64}$/.test(supplied)) return fail(403);
      try { object(key); } catch { return fail(403); }
      if(!timingSafeEqual(Buffer.from(supplied),Buffer.from(signature(key,expires)))) return fail(403);
      try { const bytes=await readFile(object(key));res.writeHead(200,{'content-type':key.endsWith('.wav')?'audio/wav':'image/webp','cache-control':'private, no-store','x-content-type-options':'nosniff'});res.end(bytes);return true; }
      catch(error) { if((error as NodeJS.ErrnoException).code==='ENOENT') return fail(404); throw error; }
    }
  };
}
