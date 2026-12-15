export * from "@xinyuzhou/admin-ui/communication/client";

export interface ModelDeliveryStatus {
    tenant_id: string;
    node_id: string;
    target_sequence: string;
    applied_sequence: string | null;
    acknowledged_at: string | null;
    lease_expires_at: string | null;
    emergency: boolean;
    state: 'pending' | 'confirmed' | 'expired' | 'failed';
    failure_code: string | null;
}
export interface ModelDeliveryResponse { items: ModelDeliveryStatus[]; lease_seconds: number }
