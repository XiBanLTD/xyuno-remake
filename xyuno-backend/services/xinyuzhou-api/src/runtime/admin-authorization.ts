import { AdminAuthorization } from '../business/auth/admin-authorization.js';
import { HttpManagementAuthorization } from '../infrastructure/auth/management-authorization.js';
import { AdminAuthorizationController } from '../api/auth/admin-authorization.js';
export const createAdminAuthorization = (management: string) => new AdminAuthorizationController(new AdminAuthorization(new HttpManagementAuthorization(management)));
export const productAdministrator = (request: Parameters<AdminAuthorizationController['administrator']>[0], management: string) => createAdminAuthorization(management).administrator(request);
export const registrationAdministrator = (request: Parameters<AdminAuthorizationController['registration']>[0], management: string, actor: Parameters<AdminAuthorizationController['registration']>[1], appId: string) => createAdminAuthorization(management).registration(request, actor, appId);
