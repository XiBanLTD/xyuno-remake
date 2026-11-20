// Existing transport error envelope shared at infrastructure boundaries. Pure business uses business/rules.
export class BusinessError extends Error {
    declare extra?: Record<string, unknown>;
    constructor(readonly status: number, readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
        super(message);
        Object.assign(this, { status, code, details });
    }
}
