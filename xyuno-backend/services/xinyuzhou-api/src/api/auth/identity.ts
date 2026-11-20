import type { IncomingMessage } from 'node:http';
import { IdentityService, IdentityFailure } from '../../business/auth/identity.js';
import { BusinessError } from '../errors.js';
export class IdentityController {
    browserSessions?: {
        authenticate(request: IncomingMessage): Promise<unknown>;
    };
    constructor(private readonly service: IdentityService) { }
    async authenticate(request: IncomingMessage) {
        if (!request.headers.authorization && this.browserSessions)
            return this.browserSessions.authenticate(request);
        try {
            return await this.service.authenticate(request.headers.authorization);
        }
        catch (error) {
            if (error instanceof IdentityFailure)
                throw new BusinessError({ unauthorized: 401, forbidden: 403, conflict: 409, unavailable: 503 }[error.reason], error.code, error.message);
            throw error;
        }
    }
}
