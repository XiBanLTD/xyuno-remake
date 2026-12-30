/** Batch 4 (G1): comments on a published work form two levels: main comments and the replies to them. */
export interface WorkCommentRow extends Record<string, unknown> {
    id: string;
    comment_id: string;
    account_id: string;
    parent_id: string | null;
    text: string;
    body: string;
    mentions: string[];
    status: string;
    created_at: Date;
    /** The creation time as the page cursor carries it: microseconds, UTC. */
    cursor_at: string;
    nickname: string;
    author_name: string | null;
    avatar: string | null;
    is_author: boolean;
    can_delete: boolean;
    is_creator: boolean;
    /** The badges the author wears, in worn order. */
    badges: { id: string; name: string; color: string; icon: string }[];
    replies: number;
    like_count: number;
    liked: boolean;
    mentioned_nickname: string | null;
    parent_excerpt: { comment_id: string; nickname: string; body: string; truncated: boolean } | null;
}
export interface VisibleComment extends Record<string, unknown> {
    id: string;
    account_id: string;
    parent_id: string | null;
}
export interface WorkCommentPage {
    work: string;
    viewer: string;
    author: string;
    parent: string | null;
    focus: string | null;
    after: { at: string; id: string } | null;
    limit: number;
}
/**
 * Every read and lock below judges visibility with the same rule: an active comment by an active account who is not blocked with the
 * viewer, and a reply only while its main comment is visible too. That keeps the page, the counts, the quoted parent and the mutations
 * from disagreeing.
 */
export interface WorkCommentsRepository {
    total(work: string, viewer: string): Promise<number>;
    page(input: WorkCommentPage): Promise<WorkCommentRow[]>;
    /** The visible comment, locked for update; undefined when it is not visible to the viewer. */
    lockVisible(work: string, viewer: string, id: string): Promise<VisibleComment | undefined>;
    /** Whether the account has a visible comment on the work (a mention target must have taken part). */
    commented(work: string, viewer: string, account: string): Promise<boolean>;
    insert(row: { id: string; account: string; work: string; text: string; mentions: string; parent: string | null }): Promise<WorkCommentRow>;
    erase(id: string): Promise<void>;
    like(id: string, account: string): Promise<boolean>;
    unlike(id: string, account: string): Promise<boolean>;
    likeCount(id: string): Promise<number>;
}
