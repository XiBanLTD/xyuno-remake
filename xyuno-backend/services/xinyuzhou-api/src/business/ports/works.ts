import type { RolePresentation, PresentationVariables } from '@xinyuzhou/contracts/role-presentation';
export interface WorkContent extends Record<string, unknown> {
    cover?: string;
    imageId?: string;
    configurationId?: string;
    opening?: string;
    contextPolicy?: unknown;
    allowStories?: boolean;
    castIds?: string[];
    cast?: {
        name: string;
        content: WorkContent;
    }[];
    tags?: string[];
    categories?: string[];
    category_ids?: string[];
    tag_ids?: string[];
    chapters?: Record<string, unknown>[];
    presentation?: RolePresentation;
    variables?: PresentationVariables;
}
export interface Snapshot {
    kind?: string;
    name?: string;
    content: WorkContent;
}
export interface Work extends Record<string, unknown>, Snapshot {
    id: string;
    account_id: string;
    kind: string;
    name: string;
    revision: number;
    updated_at: Date;
    client_ref: string | null;
    source_publication_id: string | null;
    author_name: string | null;
}
export interface Publication extends Record<string, unknown>, Snapshot {
    id: string; account_id: string; kind: string; name: string; revision: number; updated_at: Date; author_name: string | null;
    source_work_id: unknown;
    visibility: string;
    age_rating: string;
}
export interface VisiblePublication extends Record<string, unknown> {
    id: string;
    kind: string;
    name: string;
    content: WorkContent;
    revision: number;
    visibility: string;
    account_id: string;
}
export interface PublicWork extends Record<string, unknown> {
    id: string;
    kind: string;
    name: string;
    content: WorkContent;
    revision: number;
    updated_at: Date;
    author_name: string | null;
    author_id?: string;
}
export interface DraftRow extends Record<string, unknown> {
    id: string;
    client_ref: string | null;
    updated_at: Date;
}
export interface Draft {
    id?: string;
    sourcePublicationId?: string;
    updatedAt?: string;
}
export interface Preferences {
    library?: {
        drafts?: Record<string, unknown>;
    };
}
export interface WorkAccount {
    id: string;
}
export interface Safety {
    youth_enabled: boolean;
}
export interface WorkAssets {
    privateAccess(account: WorkAccount, id: string): Promise<unknown>;
    resolve(account: WorkAccount, id: string): Promise<{
        url: string;
    }>;
    references(account: WorkAccount, kind: string, id: string, content: WorkContent, options?: {
        publication: boolean;
    }): Promise<unknown>;
    grant(account: WorkAccount, id: string, kind: string, resourceId: string): Promise<unknown>;
}
export interface WorkProduct {
    submitPublication(account: WorkAccount, input: {
        publication_id: string;
        work_id: unknown;
        snapshot: Snapshot;
        source_revision: number;
        requested_visibility: string;
    }): Promise<Publication>;
    publication(account: WorkAccount, id: string, options: {
        safety?: Safety;
    }): Promise<Publication>;
    enforce(account: WorkAccount, options: {
        kind?: string;
        work?: Snapshot;
        safety?: Safety;
    }): Promise<Safety>;
}
export interface WorkScope {
    works: WorksRepository;
    assets: WorkAssets;
    product?: WorkProduct;
}
export interface WorksRepository {
    listPersonal(values: [
        accountId: string,
        cursor: string,
        kind: string | null,
        limit: number
    ]): Promise<{
        rows: Work[];
    }>;
    createPersonal(values: [
        id: string,
        accountId: string,
        kind: string,
        name: string,
        content: string,
        clientRef: string | null
    ]): Promise<{
        rows: Work[];
    }>;
    updatePersonal(values: [
        id: string,
        accountId: string,
        name: string,
        content: string
    ]): Promise<{
        rows: Work[];
    }>;
    lockSourcePublicationIds(values: [
        accountId: string,
        workId: unknown
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    retentionCandidates(values: [
        accountId: string
    ]): Promise<{
        rows: DraftRow[];
    }>;
    accountPreferences(values: [
        accountId: string
    ]): Promise<{
        rows: {
            preferences: Preferences;
        }[];
    }>;
    personalOrigins(values: [
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
            client_ref: string | null;
            source_publication_id: string | null;
        }[];
    }>;
    castReferences(values: [
        accountId: string,
        workId: unknown
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    lockSourcePublications(values: [
        accountId: string,
        workId: unknown
    ]): Promise<{
        rows: {
            id: string;
            revision: number;
        }[];
    }>;
    deleteLikeNotifications(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    withdrawPublication(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    deleteWorkReferences(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    deletePersonal(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    createPublication(values: [
        id: string,
        accountId: string,
        workId: unknown,
        kind: string,
        name: string,
        content: string,
        visibility: string,
        authorName: string | null
    ]): Promise<{
        rows: Publication[];
    }>;
    lockAuthorProfile(values: [
        id: string
    ]): Promise<{
        rows: {
            display: {
                name?: string;
            };
            freeze_publication_author: boolean;
        }[];
    }>;
    freezeWorkAuthor(values: [
        id: unknown,
        name: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    freezePublicationAuthor(values: [
        id: string,
        name: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    cancelPendingReviews(values: [
        id: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    deletePublicationReferences(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    withdrawAndReturn(values: [
        id: string
    ]): Promise<{
        rows: Publication[];
    }>;
    updatePublication(values: [
        id: string,
        accountId: string,
        visibility: string,
        content: string,
        name: string
    ]): Promise<{
        rows: Publication[];
    }>;
    discoverModerated(values: [
        cursor: string,
        query: string,
        limit: number,
        youth: boolean,
        accountId: string
    ]): Promise<{
        rows: PublicWork[];
    }>;
    discoverPublic(values: [
        cursor: string,
        query: string,
        limit: number
    ]): Promise<{
        rows: PublicWork[];
    }>;
    lockPublication(values: [
        id: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    findVisiblePublication(values: [
        id: string,
        accountId: string
    ], lock: boolean): Promise<{
        rows: VisiblePublication[];
    }>;
    lockReadyAssets(values: [
        ids: string[]
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    insertCastCopy(values: [
        id: string,
        accountId: string,
        kind: string,
        name: string,
        content: string,
        publicationId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    insertWorkCopy(values: [
        id: string,
        accountId: string,
        kind: string,
        name: string,
        content: string,
        publicationId: string
    ]): Promise<{
        rows: Work[];
    }>;
    findPersonal(accountId: string, id: unknown, lock: boolean): Promise<Work | undefined>;
    findPublication(accountId: string, id: unknown, lock: boolean): Promise<Publication | undefined>;
}
