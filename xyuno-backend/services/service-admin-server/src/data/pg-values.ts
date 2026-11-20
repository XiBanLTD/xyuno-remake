/** pg defaults int8 to text; the old Python driver returned numeric JSON. */
export function numericRows(result: { rows: Record<string, unknown>[]; fields: { name: string; dataTypeID: number }[] }) {
    return result.rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => {
        if (value !== null && typeof value === 'string' && result.fields.some(field => field.name === key && field.dataTypeID === 20)) {
            const integer = BigInt(value); return [key, integer <= BigInt(Number.MAX_SAFE_INTEGER) && integer >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(integer) : integer];
        }
        return [key, value];
    })));
}
