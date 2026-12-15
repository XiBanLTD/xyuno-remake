export type ModelNode = { tenant_id: string; node_id: string };
export type Receipt = { event_id: string; sequence: string; digest: string };
export interface ModelDeliveryStore {
  failure(node: ModelNode, receipt: Receipt, code: string): Promise<boolean>;
  latest(node: ModelNode): Promise<(Receipt & { emergency: boolean }) | null>;
  snapshot(node: ModelNode, event: string): Promise<string | null>;
  acknowledge(node: ModelNode, receipt: Receipt): Promise<string | null>;
}
