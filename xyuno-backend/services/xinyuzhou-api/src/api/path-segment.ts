import { BusinessError } from './errors.js';
/** Percent-decodes one path segment; an invalid escape such as `%ZZ` is a client error (400), not an unexpected failure. */
export function decodePathSegment(segment: string, code: string, message: string): string {
    try { return decodeURIComponent(segment); }
    catch { throw new BusinessError(400, code, message); }
}
