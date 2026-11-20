/** Python JSON integers are unbounded. Bun provides the original primitive token. */
export function parseLegacyJson(text: string): unknown {
    const parse = JSON.parse as (text: string, reviver: (key: string, value: unknown, context?: {
        source?: string;
    }) => unknown) => unknown;
    return parse(text, (_key, value, context) => {
        if (typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)) {
            return BigInt(context.source);
        }
        return value;
    });
}
