import type { CaseDomain, LiveCaseFields } from '../ports/case-archive.js';
import { imageIds,type ImageContent } from '../assets/images.js';
interface Source {
    accounts(domain:CaseDomain,ids:string[],tenant:string|null): Promise<Omit<LiveCaseFields,'review_assets'>[]>;
    previews(ids:string[],tenant:string|null):Promise<{review_id:string;id:string;width:number;height:number;object_key:string;content:ImageContent}[]>;
}
export class CaseEnrichment {
    constructor(private readonly source:Source,private readonly sign?: (key:string)=>string|Promise<string>) {}
    async load(domain:CaseDomain,ids:string[],tenant:string|null,includePreviews=true) {
        const results:LiveCaseFields[]=await this.source.accounts(domain,ids,tenant);
        if(domain!=='review' || !includePreviews) return results;
        const byId=new Map(results.map(item=> { item.review_assets={}; return [item.id,item]; }));
        if(!this.sign || !results.length) return results;
        const previews=await this.source.previews([...byId.keys()],tenant);
        await Promise.all(previews.map(async asset=>{
            if(!/^asset_[a-f0-9-]{36}$/i.test(asset.id) || !imageIds(asset.content).includes(asset.id)) return;
            try {
                byId.get(asset.review_id)!.review_assets![asset.id]={id:asset.id,width:asset.width,height:asset.height,
                    url:await this.sign!(asset.object_key),expires_at:Math.floor(Date.now()/1000)+300};
            } catch { /* The existing moderation preview permits unavailable images. */ }
        }));
        return results;
    }
}
