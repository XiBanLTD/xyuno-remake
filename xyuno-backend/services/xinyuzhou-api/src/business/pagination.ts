export function page<T extends {
    id: string;
}>(rows: T[], limit: number) { const items = rows.slice(0, limit); return { items, next_cursor: rows.length > limit ? items.at(-1)?.id : null }; }
