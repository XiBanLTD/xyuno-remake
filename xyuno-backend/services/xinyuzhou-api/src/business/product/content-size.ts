import { presentationExternalImages } from '@xinyuzhou/contracts/role-presentation';
import { parseProse } from '@xinyuzhou/contracts/semantic-prose';
import { imageIds } from '../assets/images.js';
import type { WorkContent } from '../ports/works.js';

type Attachment = { id: string; bytes: number };
export type SizeSource = 'review_snapshot' | 'publication' | 'archived_snapshot';

function externalImages(content: WorkContent): string[] {
    const presentation = content.presentation;
    const images = presentationExternalImages(presentation);
    if (content.cover) images.push(content.cover);
    if (presentation?.runtime === 'isolated') {
        images.push(...presentationExternalImages({ runtime:'isolated', showcase:content.opening }));
    } else if (presentation?.version === 2 && content.opening) {
        const pending = parseProse(content.opening, {semantic:true});
        while (pending.length) {
            const node = pending.pop()!;
            if (node.kind === 'image' && node.src) images.push(node.src);
            if (node.children) pending.push(...node.children);
        }
    }
    return images.concat((content.cast ?? []).flatMap(role => externalImages(role.content)));
}

export class PageContentSizes {
    private structured = 0n;
    private readonly attachments = new Map<string,number>();
    private unknownReferences = 0;
    private items = 0;
    add(bytes:string, assets:Map<string,number>, unknown:number) {
        this.items++;
        this.structured += BigInt(bytes);
        for (const [id,size] of assets) this.attachments.set(id,size);
        this.unknownReferences += unknown;
    }
    summary() {
        let bytes=0n;
        for(const size of this.attachments.values()) bytes+=BigInt(size);
        return {scope:'page',item_count:this.items,structured_bytes:String(this.structured),
            referenced_asset_bytes:String(bytes),distinct_known_asset_count:this.attachments.size,
            unknown_reference_count:this.unknownReferences};
    }
}

export function measureContent(content: WorkContent, structuredBytes: string, attachments: Attachment[],
    revision: unknown, source: SizeSource, measuredAt: string, page?:PageContentSizes) {
    const referenced = new Set([...imageIds(content), ...externalImages(content)]);
    const known = new Map(attachments.filter(a => referenced.has(a.id) && Number.isSafeInteger(a.bytes) && a.bytes >= 0)
        .map(a => [a.id, a.bytes]));
    page?.add(structuredBytes,known,referenced.size-known.size);
    let assetBytes = 0n;
    for (const value of known.values()) assetBytes += BigInt(value);
    return {
        structured_bytes: structuredBytes, referenced_asset_bytes: String(assetBytes),
        total_known_bytes: String(BigInt(structuredBytes) + assetBytes),
        distinct_asset_count: referenced.size, unknown_asset_count: referenced.size - known.size,
        completeness: referenced.size === known.size ? 'complete' : 'partial',
        source, source_revision: revision, measured_at: measuredAt, measurement_version: 'pg-utf8-v1',
    };
}
