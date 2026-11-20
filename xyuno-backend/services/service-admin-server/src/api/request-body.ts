import type { IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';

/** Preserve Python's distinction between JSON integers and floating literals. */
export class RequestFloat extends Number {}
export class RequestFailure extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}
export function parseRequestJson(text: string): unknown {
    // Python json.loads accepts these three non-finite float tokens. Replace
    // only unquoted values; generated sentinels cannot collide with input data.
    const marker = randomUUID(), special = new Map<string, number>();
    let source = text, quoted = false, escaped = false;
    if (/NaN|Infinity/.test(text)) { source = '';
    for (let i = 0; i < text.length; i++) {
        const char = text[i]!;
        if (quoted) { source += char; if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; continue; }
        if (char === '"') { quoted = true; source += char; continue; }
        const token = ['-Infinity', 'Infinity', 'NaN'].find(value => text.startsWith(value, i));
        if (token && text.slice(i + token.length).trimStart()[0] !== ':') {
            const key = marker + ':' + special.size; special.set(key, token === 'NaN' ? NaN : token === 'Infinity' ? Infinity : -Infinity);
            source += JSON.stringify(key); i += token.length - 1;
        } else source += char;
    } }
    const parse = JSON.parse as (text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown;
    return parse(source, (_key, value, context) => {
        if (typeof value === 'string' && special.has(value)) return new RequestFloat(special.get(value));
        if (typeof value !== 'number' || !context?.source) return value;
        if (!/^-?\d+$/.test(context.source)) return new RequestFloat(value);
        return Number.isSafeInteger(value) ? value : BigInt(context.source);
    });
}
/** Match Python json.detect_encoding and its surrogatepass byte decoding. */
export function decodeRequestJson(bytes: Uint8Array): string {
    let offset = 0, width = 1, little = false;
    const b = bytes;
    if (b[0] === 0 && b[1] === 0 && b[2] === 0xfe && b[3] === 0xff) { offset = 4; width = 4; }
    else if (b[0] === 0xff && b[1] === 0xfe && b[2] === 0 && b[3] === 0) { offset = 4; width = 4; little = true; }
    else if (b[0] === 0xfe && b[1] === 0xff) { offset = 2; width = 2; }
    else if (b[0] === 0xff && b[1] === 0xfe) { offset = 2; width = 2; little = true; }
    else if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) offset = 3;
    else if (b.length >= 4) {
        if (b[0] === 0) width = b[1] === 0 ? 4 : 2;
        else if (b[1] === 0) { little = true; width = b[2] !== 0 || b[3] !== 0 ? 2 : 4; }
    } else if (b.length === 2) {
        if (b[0] === 0) width = 2;
        else if (b[1] === 0) { width = 2; little = true; }
    }
    if (width === 1) {
        try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b.subarray(offset)); }
        catch {
            // UTF-8 surrogatepass differs only for well-formed encodings of
            // surrogate code points. Decode strictly while permitting those.
            let result = '';
            for (let i = offset; i < b.length;) {
                const first = b[i++]!; let point: number, count: number, minimum: number;
                if (first < 0x80) { point = first; count = 0; minimum = 0; }
                else if (first >= 0xc2 && first <= 0xdf) { point = first & 31; count = 1; minimum = 0x80; }
                else if (first >= 0xe0 && first <= 0xef) { point = first & 15; count = 2; minimum = 0x800; }
                else if (first >= 0xf0 && first <= 0xf4) { point = first & 7; count = 3; minimum = 0x10000; }
                else throw new SyntaxError('Invalid UTF-8');
                for (let n = 0; n < count; n++) { const next = b[i++]; if (next === undefined || (next & 0xc0) !== 0x80) throw new SyntaxError('Invalid UTF-8'); point = point * 64 + (next & 63); }
                if (point < minimum || point > 0x10ffff) throw new SyntaxError('Invalid UTF-8');
                result += String.fromCodePoint(point);
            }
            return result;
        }
    }
    if ((b.length - offset) % width) throw new SyntaxError('Truncated UTF encoding');
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength); let result = '';
    for (let i = offset; i < b.length; i += width) {
        const point = width === 2 ? view.getUint16(i, little) : view.getUint32(i, little);
        if (point > 0x10ffff) throw new SyntaxError('Invalid UTF-32');
        result += String.fromCodePoint(point);
    }
    return result;
}
export async function readJsonBody(req: IncomingMessage, limit = 65536): Promise<unknown> {
    if (req.headers['transfer-encoding'] || (req.headers['content-type'] ?? '').split(';')[0] !== 'application/json')
        throw new RequestFailure(415, '请使用 JSON 请求。');
    const token = req.headers['content-length'] ?? '0';
    if (!/^\s*[+-]?\d+\s*$/.test(token)) throw new RequestFailure(400, '请求格式不正确。');
    const length = Number(token);
    if (!(length > 0 && length <= limit)) throw new RequestFailure(413, '请求大小超限。');
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of req) {
        received += chunk.length;
        if (received > limit) throw new RequestFailure(413, '请求大小超限。');
        chunks.push(Buffer.from(chunk));
    }
    try {
        const bytes = Buffer.concat(chunks);
        return parseRequestJson(decodeRequestJson(bytes));
    } catch { throw new RequestFailure(400, '请求格式不正确。'); }
}
