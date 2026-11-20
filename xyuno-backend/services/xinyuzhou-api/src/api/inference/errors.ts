import { BusinessError } from '../../business/rules.js';
import { BusinessError as HttpError } from '../errors.js';
import { asHttpFailure } from '../failures.js';
import { transportStatus } from '../../infrastructure/inference/errors.js';
export function inferenceError(error: unknown): never {
    if (error instanceof BusinessError) {
        const status = transportStatus(error);
        if (status !== undefined)
            throw new HttpError(status, error.code, error.message, error.details);
    }
    throw asHttpFailure(error);
}
export async function inferenceAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    }
    catch (error) {
        return inferenceError(error);
    }
}
export function inferenceResult<T>(run: () => T): T {
    try {
        return run();
    }
    catch (error) {
        return inferenceError(error);
    }
}
