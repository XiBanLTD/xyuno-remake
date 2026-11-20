import type { Database } from '../data/database.js';
import { PgEmailUnit } from '../data/repositories/email.js';
import { PgInvitationsUnit } from '../data/repositories/invitations.js';
import { EmailAuth } from '../business/auth/email.js';
import { InvitationsService } from '../business/auth/invitations.js';
import { InvitationsController } from '../api/auth/invitations.js';
import { EmailController } from '../api/auth/email.js';
import type { EmailCredential, EmailPolicy, EmailMailer, EmailProvisioner } from '../business/ports/email.js';
import { aliyunMailer, platformProvisioner } from '../infrastructure/auth/email-provider.js';
interface EmailConfig extends EmailPolicy {
    mailer?: EmailMailer;
    provision?: EmailProvisioner;
    now?: () => number;
    accessKeyFile?: string;
    managementTokenFile?: string;
    management?: string;
    sender?: string;
}
export function createEmail(db: Database, credential: EmailCredential, config: EmailConfig) {
    const unit = new PgEmailUnit(db), mail = config.loginOnly ? null : config.mailer || aliyunMailer(config), provision = config.loginOnly ? null : config.provision || platformProvisioner(config);
    const service = new EmailAuth(unit, credential, config, mail, provision, config.now || Date.now);
    const invitations = new InvitationsController(new InvitationsService(new PgInvitationsUnit(db), config.appId));
    return Object.assign(new EmailController(service, config, () => unit.migrate(), invitations), { db });
}
