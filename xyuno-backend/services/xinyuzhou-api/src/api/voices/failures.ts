import { BusinessError } from '../errors.js';
import { asHttpFailure } from '../failures.js';
import { VoiceTransportError } from '../../infrastructure/voices/gateway.js';
import { publicVoiceMessage } from '../../business/voices/service.js';
export async function voiceResult<T>(run: () => Promise<T>): Promise<T> { try {
    return await run();
}
catch (error) {
    if (error instanceof VoiceTransportError)
        throw new BusinessError(error.status, error.code, publicVoiceMessage(error.message) as string);
    throw asHttpFailure(error);
} }
export function voiceTemporaryFailure(error: unknown) { return (error instanceof VoiceTransportError || error instanceof BusinessError) && error.status >= 500; }
