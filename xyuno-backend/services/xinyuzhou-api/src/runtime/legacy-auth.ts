import { createEmail } from './email.js';
import { createIdentity } from './identity.js';
import { createBrowserSessions } from './browser-sessions.js';
import * as rules from '../business/auth/email.js';
import { legacyResult, legacyAsync, asHttpFailure } from '../api/failures.js';
import { unavailableAccount as domainFailure } from '../business/auth/beta-account.js';
import * as providers from '../infrastructure/auth/email-provider.js';
type Email = ReturnType<typeof createEmail>;
type Identity = ReturnType<typeof createIdentity>;
type Browser = ReturnType<typeof createBrowserSessions>;
export interface EmailAuth extends Email {
}
export class EmailAuth {
    constructor(...args: Parameters<typeof createEmail>) { return createEmail(...args); }
}
export interface IdentityService extends Identity {
}
export class IdentityService {
    constructor(...args: Parameters<typeof createIdentity>) { return createIdentity(...args); }
}
export interface BrowserSessions extends Browser {
}
export class BrowserSessions {
    constructor(...args: Parameters<typeof createBrowserSessions>) { return createBrowserSessions(...args); }
}
export const normalizeEmail = (value: unknown) => legacyResult(() => rules.normalizeEmail(value));
export const passwordHash = (...args: Parameters<typeof rules.passwordHash>) => legacyAsync(() => rules.passwordHash(...args));
export const passwordMatches = (...args: Parameters<typeof rules.passwordMatches>) => legacyAsync(() => rules.passwordMatches(...args));
export const unavailableAccount = (...args: Parameters<typeof domainFailure>) => asHttpFailure(domainFailure(...args));
export const aliyunMailer = (...args: Parameters<typeof providers.aliyunMailer>) => { const send = providers.aliyunMailer(...args); return (...input: Parameters<typeof send>) => legacyAsync(() => send(...input)); };
export const platformProvisioner = (...args: Parameters<typeof providers.platformProvisioner>) => { const provision = providers.platformProvisioner(...args); return (...input: Parameters<typeof provision>) => legacyAsync(() => provision(...input)); };
export const manageInvitations = (auth: Pick<Email, 'adminHandle'>, input: Parameters<Email['adminHandle']>[0]) => auth.adminHandle(input);
