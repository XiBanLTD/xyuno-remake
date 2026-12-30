import { X509Certificate, createHash, verify } from 'node:crypto';
/**
 * Apple signed payloads (signed transactions and server notifications) are compact JWS, ES256, with an `x5c` chain of
 * leaf, intermediate and root. They are verified here without any network access: the root is pinned by fingerprint, so
 * nothing about the certificate chain is fetched, and no field of the payload is read before the signature holds.
 */
export const MAX_JWS_LENGTH = 65536;
const LEAF_OID = '1.2.840.113635.100.6.11.1';
const INTERMEDIATE_OID = '1.2.840.113635.100.6.2.1';
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;
/** The message is static: neither the JWS nor any decoded field reaches a log or a response. */
export class AppleSignatureInvalid extends Error {
    constructor(readonly reason: string) { super('Invalid Apple signed payload: ' + reason); }
}
const fail = (reason: string): never => { throw new AppleSignatureInvalid(reason); };
function json(segment: string): Record<string, unknown> | undefined {
    try {
        const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
    }
    catch { return undefined; }
}
function encodeOid(text: string): Buffer {
    const [a, b, ...rest] = text.split('.').map(Number), out = [40 * a + b];
    for (const arc of rest) {
        const chunk = [arc & 0x7f];
        for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
        out.push(...chunk);
    }
    return Buffer.from(out);
}
const OID_BYTES: Record<string, Buffer> = { [LEAF_OID]: encodeOid(LEAF_OID), [INTERMEDIATE_OID]: encodeOid(INTERMEDIATE_OID) };
interface Node { tag: number; start: number; end: number }
/** A minimal DER reader: the element at `offset`, or a throw on malformed input. */
function tlv(buf: Buffer, offset: number, limit = buf.length): Node {
    if (offset + 2 > limit) throw Error('truncated');
    const tag = buf[offset];
    let length = buf[offset + 1], start = offset + 2;
    if (length & 0x80) {
        const n = length & 0x7f;
        if (n === 0 || n > 4 || start + n > limit) throw Error('bad length');
        length = 0;
        for (let i = 0; i < n; i++) length = length * 256 + buf[start + i];
        start += n;
    }
    const end = start + length;
    if (end > limit) throw Error('truncated');
    return { tag, start, end };
}
function children(buf: Buffer, node: Node): Node[] {
    const out: Node[] = [];
    for (let at = node.start; at < node.end;) { const child = tlv(buf, at, node.end); out.push(child); at = child.end; }
    return out;
}
/** Certificate, tbsCertificate, [3] extensions, Extension { extnID, ... }. */
function hasExtension(der: Buffer, oid: string): boolean {
    const wanted = OID_BYTES[oid];
    try {
        const [tbs] = children(der, tlv(der, 0));
        const wrapper = children(der, tbs).find(n => n.tag === 0xa3);
        if (!wrapper) return false;
        const [list] = children(der, wrapper);
        return children(der, list).some(extension => {
            const [id] = children(der, extension);
            return id?.tag === 0x06 && der.subarray(id.start, id.end).equals(wanted);
        });
    }
    catch { return false; }
}
function certificate(entry: unknown): { der: Buffer; cert: X509Certificate } {
    if (typeof entry !== 'string' || !BASE64.test(entry)) return fail('certificate encoding');
    const der = Buffer.from(entry, 'base64');
    try { return { der, cert: new X509Certificate(der) }; }
    catch { return fail('certificate parse'); }
}
function validAt(cert: X509Certificate, at: Date): boolean {
    const from = new Date(cert.validFrom).getTime(), to = new Date(cert.validTo).getTime(), t = at.getTime();
    return Number.isFinite(from) && Number.isFinite(to) && t >= from && t <= to;
}
export interface VerifyOptions { rootFingerprint: string; at?: Date }
/** The decoded payload of a JWS whose chain, policy, validity and signature all hold. Throws `AppleSignatureInvalid` otherwise. */
export function verifyJws(compact: unknown, { rootFingerprint, at = new Date() }: VerifyOptions): Record<string, unknown> {
    if (typeof rootFingerprint !== 'string' || !FINGERPRINT.test(rootFingerprint)) fail('root fingerprint');
    if (!(at instanceof Date) || !Number.isFinite(at.getTime())) fail('verification time');
    if (typeof compact !== 'string' || compact.length > MAX_JWS_LENGTH) return fail('format');
    const parts = compact.split('.');
    if (parts.length !== 3 || !parts.every(p => SEGMENT.test(p))) fail('format');
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = json(headerPart);
    if (!header || header.alg !== 'ES256') fail('algorithm');
    const chain = header!.x5c;
    if (!Array.isArray(chain) || chain.length !== 3) fail('certificate chain length');
    const [leaf, intermediate, root] = (chain as unknown[]).map(certificate);
    if (createHash('sha256').update(root.der).digest('hex') !== rootFingerprint) fail('root fingerprint');
    const issued = intermediate.cert.checkIssued(root.cert) && intermediate.cert.verify(root.cert.publicKey)
        && leaf.cert.checkIssued(intermediate.cert) && leaf.cert.verify(intermediate.cert.publicKey);
    if (!issued || !intermediate.cert.ca) fail('certificate chain');
    if (!hasExtension(intermediate.der, INTERMEDIATE_OID) || !hasExtension(leaf.der, LEAF_OID)) fail('certificate policy');
    if (![leaf, intermediate, root].every(({ cert }) => validAt(cert, at))) fail('certificate validity');
    const key = leaf.cert.publicKey;
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') fail('leaf key');
    const signature = Buffer.from(signaturePart, 'base64url');
    if (signature.length !== 64) fail('signature');
    let ok = false;
    try { ok = verify('sha256', Buffer.from(`${headerPart}.${payloadPart}`), { key, dsaEncoding: 'ieee-p1363' }, signature); }
    catch { ok = false; }
    if (!ok) fail('signature');
    return json(payloadPart) ?? fail('payload');
}
