import { createHash } from 'node:crypto';
import {readJpegProvenance,readMp3Provenance} from './content-provenance-media.js';

export type ContentProvenanceMetadata = {
    Label: string;
    ContentProducer: string;
    ProduceID: string;
    ReservedCode1: string;
    ContentPropagator: string;
    PropagateID: string;
    ReservedCode2: string;
};
const keys = ['Label', 'ContentProducer', 'ProduceID', 'ReservedCode1', 'ContentPropagator', 'PropagateID', 'ReservedCode2'] as const;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
export const TEXT_PROVENANCE_MIME = 'application/vnd.xyuno.provenance+json';
export function contentSha256(payload: Buffer): string {
    return createHash('sha256').update(payload).digest('hex');
}
function metadata(value: unknown): ContentProvenanceMetadata {
    if (!value || typeof value !== 'object' || keys.some(key => typeof (value as Record<string, unknown>)[key] !== 'string'))
        throw new Error('invalid_content_provenance_metadata');
    const fields = value as ContentProvenanceMetadata;
    if (fields.Label !== '1' || !fields.ContentProducer.trim() || !fields.ProduceID.trim() ||
        keys.some(key => /[\u0000-\u001f\u007f]/.test(fields[key])))
        throw new Error('invalid_content_provenance_metadata');
    return Object.fromEntries(keys.map(key => [key, (value as ContentProvenanceMetadata)[key]])) as ContentProvenanceMetadata;
}
function crc32(bytes: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
}
function pngChunks(payload: Buffer): { type: string; data: Buffer; bytes: Buffer }[] {
    if (!payload.subarray(0, 8).equals(signature)) throw new Error('invalid_png_signature');
    const result = [];
    let offset = 8;
    while (offset < payload.length) {
        if (offset + 12 > payload.length) throw new Error('invalid_png_chunk');
        const size = payload.readUInt32BE(offset);
        const end = offset + size + 12;
        if (end > payload.length) throw new Error('invalid_png_chunk');
        const bytes = payload.subarray(offset, end);
        if (crc32(bytes.subarray(4, -4)) !== bytes.readUInt32BE(bytes.length - 4)) throw new Error('invalid_png_crc');
        result.push({ type: bytes.toString('ascii', 4, 8), data: bytes.subarray(8, -4), bytes });
        offset = end;
    }
    if (result[0]?.type !== 'IHDR' || result.at(-1)?.type !== 'IEND') throw new Error('invalid_png_structure');
    return result;
}
function isAigc(type: string, data: Buffer) {
    return ['iTXt', 'tEXt', 'zTXt'].includes(type) && data.subarray(0, 5).equals(Buffer.from('AIGC\0'));
}
export type ReadContentProvenance = {
    metadata: ContentProvenanceMetadata | null;
    originalHash: string;
    artifactHash: string;
    originalPayload: Buffer;
};
/** originalHash is SHA256 of exact UTF8 text bytes, or PNG bytes with AIGC text chunks removed.
 * artifactHash is SHA256 of the full downloaded file. Neither hash is a signature. */
export function readContentProvenance(payload: Buffer, mimeType: string): ReadContentProvenance {
    let originalPayload: Buffer, label: ContentProvenanceMetadata | null = null;
    if (mimeType === 'image/png') {
        const chunks = pngChunks(payload);
        const labels = chunks.filter(c => isAigc(c.type, c.data));
        if (labels.length > 1) throw new Error('ambiguous_content_provenance');
        if (labels.length) {
            const c = labels[0]!;
            // This codec writes uncompressed iTXt with empty language and translated keyword.
            if (c.type !== 'iTXt' || !c.data.subarray(5, 9).equals(Buffer.alloc(4))) throw new Error('unsupported_aigc_png_encoding');
            label = metadata(JSON.parse(c.data.subarray(9).toString('utf8')));
        }
        originalPayload = Buffer.concat([signature, ...chunks.filter(c => !isAigc(c.type, c.data)).map(c => c.bytes)]);
    } else if (mimeType === 'image/jpeg' || mimeType === 'audio/mpeg') {
        const parsed = mimeType === 'image/jpeg' ? readJpegProvenance(payload) : readMp3Provenance(payload);
        originalPayload = parsed.originalPayload;
        label = parsed.metadata === null ? null : metadata(parsed.metadata);
    } else if (mimeType === TEXT_PROVENANCE_MIME || mimeType === 'application/json') {
        const envelope = JSON.parse(payload.toString('utf8'));
        if (envelope.format !== 'xyuno-provenance/v1' || typeof envelope.content !== 'string') throw new Error('unsupported_text_provenance_format');
        label = metadata(envelope.AIGC);
        originalPayload = Buffer.from(envelope.content, 'utf8');
        if (envelope.originalHash !== contentSha256(originalPayload)) throw new Error('content_provenance_hash_mismatch');
    } else throw new Error('unsupported_content_provenance_mime');
    const originalHash = contentSha256(originalPayload);
    // ReservedCode1 may be empty or an opaque reserve value. A declared SHA-256
    // must describe the original content, never the containing artifact.
    if (label && /^[a-f0-9]{64}$/i.test(label.ReservedCode1) && label.ReservedCode1.toLowerCase() !== originalHash)
        throw new Error('content_provenance_reserved_hash_mismatch');
    return { metadata: label, originalPayload, originalHash, artifactHash: contentSha256(payload) };
}
export function embedContentProvenance(payload: Buffer, mimeType: string, value: ContentProvenanceMetadata) {
    const label = metadata(value);
    let output: Buffer, outputMime: string;
    if (mimeType === 'image/png') {
        const original = readContentProvenance(payload, mimeType).originalPayload;
        const chunks = pngChunks(original);
        const aigc = chunk('iTXt', Buffer.concat([Buffer.from('AIGC\0\0\0\0\0'), Buffer.from(JSON.stringify(label), 'utf8')]));
        output = Buffer.concat([signature, ...chunks.slice(0, -1).map(c => c.bytes), aigc, chunks.at(-1)!.bytes]);
        outputMime = mimeType;
    } else if (mimeType === 'text/plain') {
        const content = new TextDecoder('utf-8', { fatal: true }).decode(payload);
        // Preserve BOM bytes as part of canonical input by rejecting non-roundtrippable text.
        if (!Buffer.from(content, 'utf8').equals(payload)) throw new Error('noncanonical_utf8_text');
        output = Buffer.from(JSON.stringify({ format: 'xyuno-provenance/v1', content, AIGC: label, originalHash: contentSha256(payload) }), 'utf8');
        outputMime = TEXT_PROVENANCE_MIME;
    } else throw new Error('unsupported_content_provenance_mime');
    const read = readContentProvenance(output, outputMime);
    return { payload: output, mimeType: outputMime, originalHash: read.originalHash, artifactHash: read.artifactHash };
}
export function verifyContentProvenance(payload: Buffer, mimeType: string, expected: { originalHash: string; artifactHash: string }): boolean {
    const actual = readContentProvenance(payload, mimeType);
    return actual.metadata !== null && actual.originalHash === expected.originalHash && actual.artifactHash === expected.artifactHash;
}
