import type { CaseDomain, LiveCaseFields } from '../ports/case-archive.js';
import { imageIds,type ImageContent } from '../assets/images.js';
interface Source {
    accounts(domain:CaseDomain,ids:string[],tenant:string|null): Promise<Omit<LiveCaseFields,'review_assets'>[]>;
    accountsByName(domain:CaseDomain,text:string,tenant:string|null,limit:number): Promise<string[]>;
    previews(ids:string[],tenant:string|null,mediaOwner?:string):Promise<{review_id:string;id:string;width:number;height:number;bytes:number;object_key:string;content:ImageContent}[]>;
}
export class CaseEnrichment {
    constructor(private readonly source:Source,private readonly sign?: (key:string)=>string|Promise<string>) {}
    /** Ids of the accounts whose current name contains `text`; `limit` bounds the answer and `truncated` reports that more matched. */
    async searchAccounts(domain:CaseDomain,text:string,tenant:string|null,limit:number) {
        const ids=await this.source.accountsByName(domain,text,tenant,limit+1);
        return {account_ids:ids.slice(0,limit),truncated:ids.length>limit};
    }
    async load(domain:CaseDomain,ids:string[],tenant:string|null,includePreviews=true, mediaOwner?:string) {
        const results:LiveCaseFields[]=await this.source.accounts(domain,ids,tenant);
        if(domain!=='review' || !includePreviews) return results;
        const byId=new Map(results.map(item=> { item.review_assets={}; return [item.id,item]; }));
        if(!this.sign || !results.length) return results;
        const previews=await this.source.previews([...byId.keys()],tenant,mediaOwner);
        await Promise.all(previews.map(async asset=>{
            if(!/^asset_[a-f0-9-]{36}$/i.test(asset.id) || !imageIds(asset.content).includes(asset.id)) return;
            try {
                byId.get(asset.review_id)!.review_assets![asset.id]={id:asset.id,width:asset.width,height:asset.height,
                    ...(mediaOwner && {bytes:Number(asset.bytes),mime:asset.object_key.endsWith('.webp')?'image/webp':asset.object_key.endsWith('.wav')?'audio/wav':null}),
                    ...(asset.object_key.endsWith('.wav') && {mime:'audio/wav'}),
                    url:await this.sign!(asset.object_key),expires_at:Math.floor(Date.now()/1000)+300};
            } catch { /* The existing moderation preview permits unavailable images. */ }
        }));
        return results;
    }
}
