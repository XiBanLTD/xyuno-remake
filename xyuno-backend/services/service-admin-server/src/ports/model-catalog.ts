export interface ModelProvider {
  id: string;
  display_name: string;
  credential_ref: string;
  enabled: boolean;
  revision: number;
  affected_models: { id: string; version: number; display_name: string }[];
  actor_id: string;
  reason: string;
  created_at: string;
}
export interface ModelCatalogAuthority {
  providers: ModelProvider[];
}
export interface ModelCatalogSnapshot {
  tenant_id: string;
  node_id: string;
  payload: string;
  digest: string;
}
export interface ModelProviderAffected {
  item: ModelCatalogItem;
  version: ModelCatalogVersion;
}
export interface ModelCatalogItem {
  id: string;
  revision: number;
  draft: Record<string, unknown>;
  published_version: number;
  status: string;
}
export interface ModelReleaseVerification {
  pricing_mode: "free" | "per_success" | "characters" | "tokens";
  guardrail_mode: "enforce" | "observe";
}
export interface ModelCatalogVersion {
  verification?: ModelReleaseVerification;
  version: number;
  action: string;
  actor_id: string;
  reason: string;
  created_at: string;
  model: Record<string, unknown>;
}
export interface ModelCatalogStore {
  providerList(): Promise<ModelProvider[]>;
  changeProvider(
    id: string,
    revision: number,
    change: (
      old: ModelProvider | null,
      affected: ModelProviderAffected[],
    ) => {
      provider: ModelProvider;
      versions: ModelProviderAffected[];
      snapshots?: (
        active: ModelCatalogVersion[],
        sequence: string,
      ) => ModelCatalogSnapshot[];
    },
  ): Promise<ModelProvider>;
  deliveryStatus(): Promise<Record<string, unknown>[]>;
  list(): Promise<ModelCatalogItem[]>;
  read(id: string): Promise<{
    item: ModelCatalogItem;
    versions: ModelCatalogVersion[];
    draft_history: (ModelDraftAudit & { revision: number })[];
  } | null>;
  change(
    id: string,
    revision: number,
    change: (
      old: ModelCatalogItem | null,
      versions: ModelCatalogVersion[],
      authority: ModelCatalogAuthority,
    ) => Promise<ModelCatalogChange> | ModelCatalogChange,
  ): Promise<ModelCatalogItem>;
}

export interface ModelDraftAudit {
  actor_id: string;
  reason: string;
  created_at: string;
}

export interface ModelCatalogChange {
  draftAudit?: ModelDraftAudit;
  item: ModelCatalogItem;
  version?: ModelCatalogVersion;
  snapshots?: (
    active: ModelCatalogVersion[],
    sequence: string,
  ) => ModelCatalogSnapshot[];
}
