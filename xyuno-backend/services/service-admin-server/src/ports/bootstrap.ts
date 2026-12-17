export interface Principal {
    id: string;
    name: string;
    role: 'superadmin' | 'dealer';
}
export interface OwnedApplication {
    sn: string;
    config: string;
}
export interface BootstrapRepository {
    findActiveManagementPrincipal(digest: string, nowSeconds: number): Promise<Principal | undefined>;
    listDealerApplications(dealerId: string): Promise<OwnedApplication[]>;
}
export interface ManagementCredentials {
    matchesRootAuthorization(authorization: string): boolean;
    digest(token: string): string;
}
export type TenantOperator = { tenantId: string; accountId: string };
export interface BootstrapConfiguration {
    settings: Record<string, unknown>;
    voices: string[];
    clientUrl: string;
    promptVariable: string;
    configuredSnCount: number;
    /** Exact management account IDs allowed to grant sandbox credits within their tenant. */
    creditGrantOperatorIds?: readonly string[];
    /** Active management principals explicitly assigned to restricted safety review in their own tenant. */
    securityRiskReviewOperators?: readonly TenantOperator[];
    securityAuditContentOperators?: readonly TenantOperator[];
    securityAuditExportOperators?: readonly TenantOperator[];
}
export interface PublicResponseCleaner {
    clean(value: unknown): unknown;
}
