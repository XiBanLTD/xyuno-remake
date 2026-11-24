export class ManagementFailure extends Error {
    constructor(readonly kind: 'unauthorized' | 'forbidden' | 'invalid' | 'not_found' | 'conflict' | 'unavailable' | 'upstream' | 'too_large' | 'unprocessable' | 'busy' | 'unsupported_media' | 'timeout' | 'gone' | 'payment_required', message: string, readonly code?: string) { super(message); }
}
