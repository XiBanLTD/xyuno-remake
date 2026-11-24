import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { AccountsService } from '../business/accounts.js';
import { ApplicationSkService } from '../business/application-sk.js';
import { InternalRegistrationService } from '../business/internal-registration.js';
import { CustomerAccountSk } from '../business/customer-account-sk.js';
import { PgAccountsRepository } from '../data/accounts-repository.js';
import { PgApplicationSkRepository } from '../data/application-sk-repository.js';
import { PgInternalRegistrationRepository } from '../data/internal-registration-repository.js';
import { AccountsCredentials } from '../infrastructure/accounts-credentials.js';
import { AesDeviceSecrets } from '../infrastructure/device-secrets.js';
import type { ApplicationSyncPort, RuntimeRouteConfiguration } from '../ports/application-sk.js';

export interface PlatformConfiguration {
    /** The original 32-byte AES key; never generate a replacement during startup. */
    deviceSecretFile: string;
    registrationAppId: string;
    runtimeRoutes: RuntimeRouteConfiguration;
}
export function createPlatformServices(pool: Pool, config: PlatformConfiguration, synchronization: ApplicationSyncPort) {
    const secrets = new AesDeviceSecrets(readFileSync(config.deviceSecretFile));
    const accounts = new AccountsService(new PgAccountsRepository(pool), new AccountsCredentials());
    const applications = new ApplicationSkService(new PgApplicationSkRepository(pool), secrets);
    const registrationStore = new PgInternalRegistrationRepository(pool);
    const newDeviceId = () => 'dev_' + randomBytes(12).toString('hex');
    const registration = new InternalRegistrationService(registrationStore, secrets, newDeviceId);
    const customerSk = new CustomerAccountSk(registrationStore,secrets,newDeviceId);
    const accountActions = new Set(['create_account', 'create_dealer', 'set_plan', 'rotate_login', 'disable_dealer']);
    return {
        applications,
        access: {
            view: applications.view.bind(applications),
            mutate: (actor: Parameters<AccountsService['mutate']>[0], input: unknown) => {
                const action = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).action : undefined;
                return typeof action === 'string' && accountActions.has(action) ? accounts.mutate(actor, input) : applications.mutateAccess(actor, input, synchronization);
            },
        },
        registration: { initialize: () => registrationStore.initializeRotations(), customerSk: customerSk.handle.bind(customerSk), rotate: registration.rotate.bind(registration), appId: config.registrationAppId, provision: registration.provision.bind(registration) },
        identity: {
            resolve: (input: { api_key?: unknown; key_id?: unknown }) => applications.resolve(input.api_key, input.key_id),
            runtimeRoutes: (key: unknown, id: unknown) => applications.runtimeRoutes(key, id, config.runtimeRoutes),
        },
    };
}
