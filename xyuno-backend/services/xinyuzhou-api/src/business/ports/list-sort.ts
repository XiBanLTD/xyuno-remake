/** Sorting contract shared by business queries and repository implementations. */
export type ListSort = {
    scope: string; field: string; direction: 'asc' | 'desc';
    after: {value: string | null; id: string} | null;
};
