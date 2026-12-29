import type { Database } from '../data/database.js';
import { PgEmailUnit } from '../data/repositories/email.js';
import { PgInvitationsUnit } from '../data/repositories/invitations.js';
import { ManagedAccountSk } from '../business/auth/managed-account-sk.js';
import type { AccountSkPlatform } from '../business/ports/managed-account-sk.js';
import { accountSkPlatform } from '../infrastructure/auth/account-sk-platform.js';
import { EmailSkRotation } from '../business/auth/email-sk-rotation.js';
import { EmailAuth } from '../business/auth/email.js';
import { InvitationsService } from '../business/auth/invitations.js';
import { InvitationsController } from '../api/auth/invitations.js';
import { EmailController } from '../api/auth/email.js';
import type { RegistrationEffects, EmailCredential, EmailPolicy, EmailMailer, EmailProvisioner, EmailKeyRotator, VerifyLoginDevice } from '../business/ports/email.js';
import { aliyunMailer, platformProvisioner, platformKeyRotator, platformLoginVerifier } from '../infrastructure/auth/email-provider.js';
interface EmailConfig extends EmailPolicy {
    mailer?: EmailMailer;
    provision?: EmailProvisioner;
    rotateSk?: EmailKeyRotator;
    verifyLoginDevice?: VerifyLoginDevice;
    accountSkPlatform?: AccountSkPlatform;
    now?: () => number;
    accessKeyFile?: string;
    managementTokenFile?: string;
    management?: string;
    sender?: string;
    effects?: RegistrationEffects;
}
export function createEmail(db: Database, credential: EmailCredential, config: EmailConfig) {
    const unit = new PgEmailUnit(db), mail = config.loginOnly ? null : config.mailer || aliyunMailer(config), provision = config.loginOnly ? null : config.provision || platformProvisioner(config);
    const keyRotator = config.rotateSk || (config.managementTokenFile && config.management ? platformKeyRotator(config) : null);
    const rotation = new EmailSkRotation(unit, credential, config.appId, keyRotator);
    const verifyLoginDevice = config.verifyLoginDevice || (config.managementTokenFile && config.management ? platformLoginVerifier(config) : undefined);
    const platform=config.accountSkPlatform || (config.management && config.managementTokenFile ? accountSkPlatform(config.management,config.managementTokenFile) : null);
    const managedSk=platform?new ManagedAccountSk(unit,credential,platform):undefined;
    const service = new EmailAuth(unit, credential, config, mail, provision, config.now || Date.now, rotation, verifyLoginDevice,managedSk,config.effects);
    const invitations = new InvitationsController(new InvitationsService(new PgInvitationsUnit(db), config.appId));
    return Object.assign(new EmailController(service, config, () => unit.migrate(), invitations,managedSk), { db });
}
