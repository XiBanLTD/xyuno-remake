import { ManagementFailure } from './errors.js';
import type { DeviceSecrets } from '../ports/device-secrets.js';
import type { AccountSkReceipt, InternalRegistrationRepository, RegistrationStore } from '../ports/internal-registration.js';

function invalid(): never { throw new ManagementFailure('invalid', '客户账号 SK 参数无效。'); }
function identifier(value: unknown): string {
    if (typeof value !== 'string' || !value.length || value.length > 200 || value.includes('\0')) invalid();
    return value;
}
function conflict(): never { throw new ManagementFailure('conflict', '该操作与当前绑定或有效 SK 不一致。'); }
function forbidden(): never { throw new ManagementFailure('forbidden', '设备或应用不属于该账号租户，或其授权已失效。'); }

export class CustomerAccountSk {
    constructor(private readonly repository: InternalRegistrationRepository, private readonly secrets: DeviceSecrets,
        private readonly newDeviceId: () => string, private readonly now = () => Math.floor(Date.now()/1000)) {}

    private async bound(db: RegistrationStore, tenant: string, deviceId: string) {
        const device = await db.device(deviceId);
        if (!device || device.dealer_id !== tenant || device.disabled || device.deleted || (device.expires_at && device.expires_at <= this.now())) forbidden();
        const app = await db.app(device.app_id);
        if (!app || app.dealer_id !== tenant || app.disabled || app.deleted_at) forbidden();
        const key = await db.key(deviceId);
        if (!key || key.expires_at <= this.now()) forbidden();
        return { device, key };
    }
    private async delivery(db: RegistrationStore, receipt: AccountSkReceipt, actor: string) {
        if (receipt.actor_id !== actor) forbidden();
        const {device,key} = await this.bound(db,receipt.tenant_id,receipt.device_id);
        if (device.app_id !== receipt.app_id || key.id !== receipt.new_key_id) conflict();
        if (!key.ciphertext) throw new ManagementFailure('unavailable','当前密钥的备份不可读取。');
        return {app_id:device.app_id,device_id:device.id,tenant_id:device.dealer_id,key_id:key.id,
            issued_sk:this.secrets.decrypt(key.id,key.ciphertext,key.digest)};
    }
    async handle(body: Record<string,unknown>) {
        const action = body.action;
        if (action !== 'inspect' && action !== 'issue' && action !== 'reset' && action !== 'receipt') invalid();
        const fields = action === 'inspect' ? ['action','account_id','tenant_id','device_id'] :
            action === 'receipt' ? ['action','account_id','tenant_id','operation_id','actor_id'] :
            ['action','account_id','tenant_id','app_id','subject','operation_id','actor_id',...(action === 'reset' ? ['device_id','key_id'] : [])];
        if (Object.keys(body).length !== fields.length || !fields.every(k=>Object.hasOwn(body,k))) invalid();
        const account = identifier(body.account_id), tenant = identifier(body.tenant_id);
        return this.repository.transaction(async db => {
            const plan = await db.plan(tenant);
            if (!plan || plan.disabled || (plan.expires_at && plan.expires_at <= this.now())) forbidden();
            if (action === 'inspect') {
                if (body.device_id === null) return {applications:await db.applications(tenant),binding:null};
                const {device,key} = await this.bound(db,tenant,identifier(body.device_id));
                return {applications:[],binding:{app_id:device.app_id,device_id:device.id,key_id:key.id}};
            }
            const actor = identifier(body.actor_id), op = identifier(body.operation_id);
            if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(op)) invalid();
            const previous = await db.accountSkReceipt(account,tenant,op);
            if (action === 'receipt') {
                if (!previous) throw new ManagementFailure('not_found','尚未找到该操作的回执。');
                return this.delivery(db,previous,actor);
            }
            const appId = identifier(body.app_id);
            const subject = body.subject;
            if (!(action === 'reset' && subject === null) && (typeof subject !== 'string' || !/^xyr_[0-9a-f]{64}$/.test(subject))) invalid();
            const source = subject as string|null;
            const oldKey = action === 'reset' ? identifier(body.key_id) : null;
            const expectedDevice = action === 'reset' ? identifier(body.device_id) : null;
            if (previous) {
                if (previous.actor_id !== actor || previous.action !== action || previous.app_id !== appId || previous.subject !== source ||
                    previous.old_key_id !== oldKey || (expectedDevice !== null && previous.device_id !== expectedDevice)) conflict();
                return this.delivery(db,previous,actor);
            }
            const registration = source ? await db.existing(source) : undefined;
            let deviceId: string, expiry: number;
            if (action === 'issue') {
                const app = await db.app(appId);
                if (!app || app.dealer_id !== tenant || app.disabled || app.deleted_at) forbidden();
                if (registration || await db.accountSkIssue(account,tenant)) conflict();
                deviceId = this.newDeviceId();
                expiry = this.now() + 3650*86400;
                await db.createDevice(deviceId,tenant,appId,'客户账号 '+account);
                await db.register(source!,appId,deviceId);
            } else {
                deviceId = expectedDevice!;
                const {device,key} = await this.bound(db,tenant,deviceId);
                if (device.app_id !== appId || (source && (!registration || registration.device_id !== deviceId || registration.app_id !== appId))) forbidden();
                if (key.id !== oldKey) conflict();
                expiry = key.expires_at;
            }
            const next = this.secrets.issue();
            await db.createKey(deviceId,{id:next.keyId,ciphertext:next.ciphertext,digest:next.digest,expires_at:expiry});
            const receipt: AccountSkReceipt = {account_id:account,tenant_id:tenant,operation_id:op,actor_id:actor,action,subject:source,
                app_id:appId,device_id:deviceId,old_key_id:oldKey,new_key_id:next.keyId};
            await db.recordAccountSk(receipt);
            return {app_id:appId,device_id:deviceId,tenant_id:tenant,key_id:next.keyId,issued_sk:next.key};
        });
    }
}
