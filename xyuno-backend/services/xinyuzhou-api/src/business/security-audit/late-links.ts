import type { LateAuditLinkStore } from '../ports/late-audit-links.js';
import type { AuditLinkReader } from '../ports/security-audit.js';

export class LateAuditLinks {
  constructor(private readonly store: LateAuditLinkStore,private readonly read: AuditLinkReader,
    private readonly bindings: ReadonlyMap<string,string>) {}

  async tick() {
    const candidates = await this.store.claim([...this.bindings.keys()]);
    if (!candidates.length) return;
    const links = new Map((await this.read([...new Set(candidates.map(row=>row.bailian_request_id))]))
      .map(link=>[link.bailian_request_id,link]));
    for (const row of candidates) {
      const link = links.get(row.bailian_request_id);
      if (link && this.bindings.get(row.provider_account_id)===link.evidence.procurement_account_id)
        await this.store.apply(row,link);
    }
  }
}
