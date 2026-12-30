import { pagination } from './query.js';
import { createHash } from 'node:crypto';
import { fields, text, requireValue } from '../rules.js';
import { id, positive, nonnegative, bool, enumValue, page, json } from './values.js';
import type { CommerceScope, CommerceContext, CommerceAdminContext, CommerceAccount, CommerceBilling } from '../ports/product-commerce.js';
function required<T>(row: T | undefined, message: string): T { requireValue(row, 'not_found', message, 'missing'); return row; }
const inviteCode = (accountId: string) => createHash('md5').update(accountId).digest('hex').slice(0, 12);
const future = (value: unknown, label: string) => {
    if (!value)
        return null;
    const date = new Date(value as string | number);
    requireValue(Number.isFinite(date.getTime()), 'invalid_date', `${label}不是有效时间。`);
    return date;
};
export class CommerceService {
    constructor(private readonly sandboxPayments: boolean) { }
    private async requireBilling(c: CommerceScope): Promise<CommerceBilling> { requireValue(c.billing, 'billing_unavailable', '账本服务未配置。', 'unavailable'); return c.billing; }
    async commerceCatalog(c: CommerceScope, { account, query }: CommerceContext) {
        const { limit, cursor } = pagination(query!);
        return {
            ...page((await c.commerce.catalog([account.tenant_id, cursor, limit + 1])).rows, limit),
            payment_mode: 'sandbox',
            real_payment: false,
        };
    }
    async wallet(c: CommerceScope, { account }: CommerceContext) {
        return {
            ...(await (await this.requireBilling(c)).wallet(account, {})),
            mode: 'sandbox',
            units_per_point: 1000000,
        };
    }
    async ledger(c: CommerceScope, { account, query }: CommerceContext) {
        const { limit, cursor } = pagination(query!);
        return (await this.requireBilling(c)).entries(account, {
            limit,
            cursor: cursor || undefined,
        });
    }
    async orders(c: CommerceScope, { account, operation, body, query }: CommerceContext) {
        if (operation === 'read') {
            const { limit, cursor } = pagination(query!);
            return page((await c.commerce.orders([account.id, cursor, limit + 1])).rows, limit);
        }
        fields(body, ['product_id']);
        text(body.product_id, 'product_id', 120, true);
        requireValue(this.sandboxPayments && c.billing, 'payment_unavailable', '当前支付服务未开放。', 'unavailable');
        const product = await required(await c.commerce.availableProduct([body.product_id, account.tenant_id]), '内容不存在或无权访问。');
        return (await c.commerce.insertOrder([id('order'), account.id, product.id, json(product)])).rows[0];
    }
    async orderPay(c: CommerceScope, { account, params, body }: CommerceContext) {
        fields(body, []);
        requireValue(this.sandboxPayments, 'payment_unavailable', '沙箱支付未开启；未连接真实支付渠道。', 'unavailable');
        const billing = await this.requireBilling(c);
        const order = await required(await c.commerce.paymentOrder([params[0], account.id]), '内容不存在或无权访问。');
        if (order.status === 'paid')
            return { ...order, replay: true, real_payment: false };
        requireValue(order.status === 'pending', 'invalid_order_state', '订单不能再次支付。', 'conflict');
        const product = order.snapshot, price = Number(product.price);
        if (product.kind === 'credits') {
            await billing.credit(account, {
                operationId: 'order:' + order.id,
                amount: positive(product.config.credits, 'credits'),
                reason: 'sandbox_topup',
                metadata: { order_id: order.id },
            });
        }
        else {
            requireValue(!product.beneficiary_id || product.beneficiary_id !== account.id, 'self_purchase', '不能购买向自己分账的商品。');
            if (product.beneficiary_id)
                await required(await c.commerce.activeBeneficiary([product.beneficiary_id]), '该商品创作者已停用，暂时不能购买。');
            if (product.kind === 'decoration') {
                const exists = (await c.commerce.ownedDecoration([account.id, product.id])).rows.length;
                requireValue(!exists, 'already_owned', '已经拥有该装扮。', 'conflict');
            }
            if (price)
                await billing.debit(account, {
                    operationId: 'order:' + order.id,
                    amount: price,
                    reason: 'sandbox_purchase',
                    metadata: { order_id: order.id, product_id: product.id },
                });
            if (product.kind === 'membership') {
                const days = positive(product.config.days, 'days', 3660);
                await c.commerce.extendMembership([
                    id('entitlement'),
                    account.id,
                    order.id,
                    product.id,
                    json(product.config),
                    days,
                ]);
            }
            else
                await c.commerce.grantDecoration([
                    id('entitlement'),
                    account.id,
                    order.id,
                    product.id,
                    json(product.config),
                ]);
            if (product.beneficiary_id && Number(product.share_bps) > 0) {
                const amount = Number((BigInt(price) * BigInt(product.share_bps)) / 10000n);
                if (amount)
                    await c.commerce.insertEarning([id('earning'), product.beneficiary_id, order.id, amount]);
            }
        }
        return {
            ...(await c.commerce.markPaid([order.id])).rows[0],
            real_payment: false,
        };
    }
    async orderRefund(c: CommerceScope, { account, params, body }: CommerceContext) {
        fields(body, []);
        const billing = await this.requireBilling(c), order = await required(await c.commerce.refundOrder([params[0], account.id]), '内容不存在或无权访问。');
        if (order.status === 'refunded')
            return { ...order, replay: true, real_payment: false };
        requireValue(order.status === 'paid', 'invalid_order_state', '只有已支付订单可以退款。', 'conflict');
        const product = order.snapshot, price = Number(product.price);
        const earning = (await c.commerce.orderEarning([order.id])).rows[0];
        requireValue(!earning || earning.status !== 'settled', 'refund_window_closed', '分账收益已结算，不能再执行沙箱退款。', 'conflict');
        if (product.kind === 'credits')
            await billing.debit(account, {
                operationId: 'order-refund:' + order.id,
                amount: positive(product.config.credits, 'credits'),
                reason: 'sandbox_topup_refund',
            });
        else {
            if (price)
                await billing.credit(account, {
                    operationId: 'order-refund:' + order.id,
                    amount: price,
                    reason: 'sandbox_purchase_refund',
                });
            await c.commerce.revokeEntitlements([order.id, account.id]);
        }
        await c.commerce.cancelEarnings([order.id]);
        return {
            ...(await c.commerce.markRefunded([order.id])).rows[0],
            real_payment: false,
        };
    }
    async memberships(c: CommerceScope, { account }: CommerceContext) {
        const rows = (await c.commerce.memberships([account.id])).rows;
        return {
            items: rows,
            active: rows.some((x) => new Date(x.starts_at) <= new Date()),
            expires_at: rows.at(-1)?.expires_at || null,
        };
    }
    async checkins(c: CommerceScope, { account, operation, body, query }: CommerceContext) {
        if (operation === 'read') {
            const { limit } = pagination(query!);
            return {
                items: (await c.commerce.checkins([account.id, limit])).rows,
                timezone: 'Asia/Shanghai',
            };
        }
        fields(body, []);
        // Once the daily plan is in force the daily check-in is the only one; its reward day starts at 04:00, not at midnight.
        requireValue(!(c.billing && await c.billing.dailyPlan()), 'checkin_moved', '每日签到已升级，请使用每日签到。', 'conflict');
        const day = (await c.commerce.currentDay([])).rows[0].day;
        const old = (await c.commerce.findCheckin([account.id, day])).rows[0];
        if (old)
            return { ...old, replay: true };
        const amount = 1000000;
        await (await this.requireBilling(c)).credit(account, {
            operationId: 'checkin:' + day,
            amount,
            reason: 'daily_checkin',
        });
        return (await c.commerce.insertCheckin([account.id, day, amount])).rows[0];
    }
    async cdkRedeem(c: CommerceScope, { account, body }: CommerceContext) {
        fields(body, ['code']);
        text(body.code, 'code', 100, true);
        const hash = createHash('sha256').update((body.code as string).trim()).digest('hex');
        const code = await required(await c.commerce.lockCdk([hash, account.tenant_id]), '兑换码不存在。');
        const old = (await c.commerce.cdkClaim([code.id, account.id])).rows.length;
        if (old)
            return { id: code.id, redeemed: true, amount: code.amount, replay: true };
        requireValue(code.enabled &&
            code.uses < code.max_uses &&
            (!code.expires_at || new Date(code.expires_at) > new Date()), 'cdk_unavailable', '兑换码已用完或已失效。', 'conflict');
        await (await this.requireBilling(c)).credit(account, {
            operationId: 'cdk:' + code.id,
            amount: Number(code.amount),
            reason: 'cdk_redeem',
        });
        await c.commerce.insertCdkClaim([code.id, account.id]);
        await c.commerce.incrementCdk([code.id]);
        return { id: code.id, redeemed: true, amount: code.amount };
    }
    async inventory(c: CommerceScope, { account, query }: CommerceContext) {
        const { limit, cursor } = pagination(query!);
        return page((await c.commerce.inventory([account.id, cursor, limit + 1])).rows, limit);
    }
    async equip(c: CommerceScope, { account, params, body }: CommerceContext) {
        fields(body, ['equipped']);
        bool(body.equipped, 'equipped');
        const item = await required(await c.commerce.lockDecoration([params[0], account.id]), '内容不存在或无权访问。');
        if (body.equipped)
            await c.commerce.unequipSlot([account.id, item.config.slot || 'theme']);
        return (await c.commerce.equip([item.id, body.equipped])).rows[0];
    }
    async withdrawals(c: CommerceScope, { account, operation, body, query }: CommerceContext) {
        if (operation === 'read') {
            const { limit, cursor } = pagination(query!);
            return {
                ...page((await c.commerce.withdrawals([account.id, cursor, limit + 1])).rows, limit),
                real_withdrawal: false,
            };
        }
        fields(body, ['amount']);
        positive(body.amount);
        requireValue(this.sandboxPayments, 'withdrawal_unavailable', '未配置真实出款渠道。', 'unavailable');
        const earning = await this.earnings(c, {
            account,
            query: {},
        });
        requireValue((body.amount as number) <= earning.withdrawable, 'insufficient_earnings', '可提现的已结算创作者收益不足。', 'payment_required');
        const withdrawalId = id('withdrawal');
        await (await this.requireBilling(c)).debit(account, {
            operationId: 'withdrawal:' + withdrawalId,
            amount: body.amount,
            reason: 'sandbox_withdrawal_request',
        });
        return {
            ...(await c.commerce.insertWithdrawal([withdrawalId, account.id, body.amount])).rows[0],
            real_withdrawal: false,
        };
    }
    async earnings(c: CommerceScope, { account, query }: Pick<CommerceContext, 'account' | 'query'>) {
        const { limit, cursor } = pagination(query!);
        const summary = (await c.commerce.earningTotals([account.id])).rows[0];
        const available = BigInt((await (await this.requireBilling(c)).wallet(account, {}))
            .available);
        const unwithdrawn = BigInt(summary.settled) - BigInt(summary.withdrawn);
        const withdrawable = unwithdrawn <= 0n
            ? 0n
            : unwithdrawn < available
                ? unwithdrawn
                : available;
        const items = (await c.commerce.earnings([account.id, cursor, limit + 1])).rows;
        return {
            ...page(items, limit),
            pending: summary.pending,
            settled: summary.settled,
            withdrawn: summary.withdrawn,
            // The wallet bounds the result below Number.MAX_SAFE_INTEGER; lifetime
            // aggregate totals remain exact decimal strings, even after many payouts.
            withdrawable: Number(withdrawable),
            mode: 'sandbox',
        };
    }
    async invitePolicy(c: CommerceScope, tenant: string | undefined) {
        return ((await c.commerce.invitePolicy([tenant])).rows[0] || {
            tenant_id: tenant,
            bind_reward: 0,
            conversation_reward: 0,
            enabled: false,
            revision: 0,
        });
    }
    async invite(c: CommerceScope, { account, query }: CommerceContext) {
        const invitation = (await c.commerce.inviter([account.id])).rows[0];
        const count = (await c.commerce.inviteCount([account.id])).rows[0].n;
        const { limit, cursor } = pagination(query!);
        const inviteRows = (await c.commerce.invitees([account.id, cursor, limit + 1])).rows;
        const outstanding = c.billing ? (await c.commerce.inviteOutstanding([account.id, account.tenant_id!])).rows : [];
        return {
            ...(outstanding.length ? { pending: { claimable_amount: String(outstanding.reduce((sum, row) => sum + BigInt(row.remaining), 0n)), claimable_count: outstanding.length,
                registration_pending: String(outstanding.filter(row => row.stage === 'registration').reduce((sum, row) => sum + BigInt(row.remaining), 0n)) } } : {}),
            code: inviteCode(account.id),
            inviter_id: invitation?.inviter_id || null,
            bound_at: invitation?.bound_at || null,
            invited_count: count,
            policy: await this.invitePolicy(c, account.tenant_id),
            invitations: page(inviteRows, limit),
        };
    }
    async inviteBind(c: CommerceScope, { account, body }: CommerceContext) {
        fields(body, ['code']);
        requireValue(/^[a-f0-9]{12}$/i.test((body.code || '') as string), 'invalid_code', '邀请码无效。');
        const inviter = await required(await c.commerce.findInviter([(body.code as string).toLowerCase()]), '邀请码不存在。');
        requireValue(inviter.id !== account.id, 'invalid_inviter', '不能绑定自己的邀请码。');
        await c.commerce.lockInviteGraph([
            'product:invite-graph',
        ]);
        await c.core.allowContact(account.id, inviter.id);
        const old = (await c.commerce.lockInvitation([account.id])).rows[0];
        requireValue(!old?.inviter_id || old.inviter_id === inviter.id, 'invite_already_bound', '账号已绑定其他邀请人。', 'conflict');
        if (old?.inviter_id)
            return { inviter_id: inviter.id, replay: true };
        // Recursive traversal prevents circular attribution chains, even across several accounts.
        const cycle = await c.commerce.inviteCycle([inviter.id, account.id]);
        requireValue(!cycle.rows.length, 'invite_cycle', '邀请关系不能形成循环。');
        const policy = await this.invitePolicy(c, inviter.tenant_id);
        // While the daily plan is in force both sides are rewarded by claim, as timed general credit: the inviter for the binding and
        // the invited for registering. Earlier bindings keep paying at once.
        const byClaim = !!c.billing && await c.billing.dailyPlan();
        const snapshot = {
            tenant_id: policy.tenant_id,
            revision: policy.revision,
            bind_reward: policy.enabled ? Number(policy.bind_reward) : 0,
            conversation_reward: policy.enabled
                ? Number(policy.conversation_reward)
                : 0,
            ...(byClaim ? { delivery: 'claim_timed', invitee_reward: policy.enabled ? Number(policy.bind_reward) : 0 } : {}),
        };
        await c.commerce.bindInvitation([account.id, inviteCode(account.id), inviter.id, json(snapshot)]);
        if (snapshot.bind_reward && !byClaim)
            await (await this.requireBilling(c)).credit(inviter, {
                operationId: 'invite-bind:' + account.id,
                amount: snapshot.bind_reward,
                reason: 'invite_reward',
                metadata: { invited_id: account.id, stage: 'bind' },
            });
        const paid = byClaim ? 0 : snapshot.bind_reward;
        await c.core.event(inviter.id, 'invite_bound', account.id, {
            awarded: paid,
        });
        return {
            inviter_id: inviter.id,
            bound: true,
            awarded_to_inviter: paid,
        };
    }
    /** One claim for everything owed to the account: the binding and conversation rewards of its invitations and its own registration reward. */
    private async inviteClaimAll(c: CommerceScope, account: CommerceAccount) {
        const billing = await this.requireBilling(c);
        const rows = (await c.commerce.inviteOutstanding([account.id, account.tenant_id!])).rows;
        if (!rows.length) return { claimed: false, awarded: 0 };
        const total = rows.reduce((sum, row) => sum + BigInt(row.remaining), 0n);
        const operationId = id('invite');
        const grant = await billing.grantTimedGeneral(account, { operationId, amount: Number(total), reason: 'invite_reward' });
        let left = BigInt(grant.granted);
        const parts: { invited: string; stage: string; amount: string }[] = [], completed: string[] = [];
        for (const row of rows) {
            if (!left) break;
            const due = BigInt(row.remaining), amount = left < due ? left : due;
            parts.push({ invited: row.id, stage: row.stage, amount: String(amount) });
            if (row.stage === 'conversation' && amount === due) completed.push(row.id);
            left -= amount;
        }
        await c.commerce.insertInvitePayouts([account.id, operationId, json(parts)]);
        if (completed.length) await c.commerce.markInvitesClaimed([account.id, completed]);
        await c.core.event(account.id, 'invite_reward', operationId, { awarded: grant.granted, expires_at: grant.expires_at });
        return { claimed: true, awarded: grant.granted, expires_at: grant.expires_at, remaining: String(total - BigInt(grant.granted)) };
    }
    async inviteClaim(c: CommerceScope, { account, body }: CommerceContext) {
        if (body && typeof body === 'object' && 'all' in body) {
            fields(body, ['all']);
            requireValue(body.all === true, 'invalid_invitation', '领取方式无效。');
            return this.inviteClaimAll(c, account);
        }
        fields(body, ['account_id']);
        const invitation = await required(await c.commerce.lockInviteReward([text(body.account_id, 'account_id', 120, true), account.id]), '内容不存在或无权访问。');
        if (invitation.conversation_claimed_at)
            return {
                account_id: invitation.account_id,
                claimed: true,
                replay: true,
                awarded: 0,
            };
        const amount = Number(invitation.reward_snapshot.conversation_reward || 0);
        requireValue(amount > 0, 'invite_reward_unavailable', '该邀请没有待领取的会话奖励。', 'conflict');
        const completed = await c.commerce.completedInviteTurn([invitation.account_id, invitation.bound_at]);
        requireValue(completed.rows.length, 'invite_incomplete', '被邀请用户需在绑定后完成一次真实AI对话。', 'conflict');
        await (await this.requireBilling(c)).credit(account, {
            operationId: 'invite-conversation:' + invitation.account_id,
            amount,
            reason: 'invite_reward',
            metadata: { invited_id: invitation.account_id, stage: 'conversation' },
        });
        await c.commerce.markInviteReward([invitation.account_id]);
        await c.core.event(account.id, 'invite_reward', invitation.account_id, {
            awarded: amount,
        });
        return {
            account_id: invitation.account_id,
            claimed: true,
            awarded: amount,
        };
    }
    async activities(c: CommerceScope, { account, query }: CommerceContext) {
        const { limit, cursor } = pagination(query!);
        return page((await c.commerce.activities([account.id, account.tenant_id, cursor, limit + 1])).rows, limit);
    }
    async availableActivity(c: CommerceScope, account: CommerceAccount, activityId: string) {
        return required(await c.commerce.availableActivity([activityId, account.tenant_id]), '活动不存在或已结束。');
    }
    async activityJoin(c: CommerceScope, { account, params, body }: CommerceContext) {
        fields(body, ['evidence']);
        text(body.evidence || '', 'evidence', 2000);
        await this.availableActivity(c, account, params[0]);
        return (await c.commerce.joinActivity([id('participation'), params[0], account.id, body.evidence || ''])).rows[0];
    }
    async activityClaim(c: CommerceScope, { account, params, body }: CommerceContext) {
        fields(body, ['stage']);
        enumValue(body.stage, ['primary', 'secondary'], 'stage');
        await c.core.enforce(account, { kind: 'commerce' });
        const activity = await this.availableActivity(c, account, params[0]);
        const participation = await required(await c.commerce.lockParticipation([activity.id, account.id]), '请先参与活动。');
        requireValue(participation.review_status === 'approved', 'activity_review_pending', '活动参与申请需经运营审核通过。', 'conflict');
        const column = body.stage === 'primary' ? 'primary_claimed' : 'secondary_claimed';
        if (participation[column])
            return { ...participation, replay: true };
        if (body.stage === 'secondary') {
            requireValue(participation.primary_claimed, 'primary_required', '请先领取第一阶段奖励。', 'conflict');
            const completed = await c.commerce.completedActivityTurn([account.id, participation.created_at]);
            requireValue(completed.rows.length, 'activity_incomplete', '参与后完成一次真实AI对话，才能领取第二阶段奖励。', 'conflict');
        }
        const amount = Number(body.stage === 'primary'
            ? activity.primary_reward
            : activity.secondary_reward);
        if (amount)
            await (await this.requireBilling(c)).credit(account, {
                operationId: 'activity:' + activity.id + ':' + body.stage,
                amount,
                reason: 'activity_reward',
                metadata: { activity_id: activity.id, stage: body.stage },
            });
        const result = (await c.commerce.markActivityReward([participation.id], column)).rows[0];
        return { ...result, awarded: amount };
    }
    async adminCatalog(c: CommerceScope, { tenant, body, resource }: CommerceAdminContext) {
        fields(body, [
            'tenant_id',
            'name',
            'kind',
            'price',
            'config',
            'enabled',
            'beneficiary_id',
            'share_bps',
        ]);
        const old = resource
            ? await required(await c.commerce.adminProduct([resource, tenant]), '内容不存在或无权访问。')
            : null;
        const kind = enumValue(body.kind ?? old?.kind, ['credits', 'membership', 'decoration'], 'kind');
        requireValue(!old || old.kind === kind, 'invalid_product_change', '商品类型创建后不可变更。');
        const name = text(body.name ?? old?.name, 'name', 100, true), price = nonnegative(body.price ?? Number(old?.price || 0));
        const config = body.config ?? old?.config ?? {};
        if (kind === 'credits') {
            fields(config, ['credits']);
            positive(config.credits, 'credits');
        }
        if (kind === 'membership') {
            fields(config, ['days', 'label']);
            positive(config.days, 'days', 3660);
            if (config.label)
                text(config.label, 'label', 50);
        }
        if (kind === 'decoration') {
            fields(config, ['slot', 'value', 'label']);
            enumValue(config.slot || 'theme', ['theme', 'avatar_frame', 'bubble'], 'slot');
            text(config.value, 'value', 200, true);
            if (config.label)
                text(config.label, 'label', 50);
            requireValue(!/[<>]/.test(config.value as string), 'invalid_decoration', '装扮值不能包含HTML。');
        }
        const enabled = 'enabled' in body
            ? bool(body.enabled, 'enabled')
            : (old?.enabled ?? true);
        const targetTenant = old?.tenant_id ||
            tenant ||
            text(body.tenant_id || '*', 'tenant_id', 120, true);
        const beneficiary = body.beneficiary_id === null
            ? null
            : (body.beneficiary_id ?? old?.beneficiary_id ?? null), share = nonnegative(body.share_bps ?? old?.share_bps ?? 0, 'share_bps', 10000);
        requireValue(!!beneficiary === share > 0 && !(kind === 'credits' && beneficiary), 'invalid_revenue_share', '分账需同时配置受益账号和比例，充值商品不能分账。');
        if (beneficiary)
            await required(await c.commerce.approvedCreator([beneficiary, tenant]), '受益人需为当前运营范围内已批准的创作者。');
        if (old)
            return (await c.commerce.updateProduct([old.id, name, price, json(config), enabled, beneficiary, share])).rows[0];
        return (await c.commerce.insertProduct([
            id('product'),
            targetTenant,
            name,
            kind,
            price,
            json(config),
            enabled,
            beneficiary,
            share,
        ])).rows[0];
    }
    async adminActivity(c: CommerceScope, { tenant, body, resource }: CommerceAdminContext) {
        fields(body, [
            'tenant_id',
            'title',
            'description',
            'primary_reward',
            'secondary_reward',
            'enabled',
            'starts_at',
            'ends_at',
        ]);
        const old = resource
            ? await required(await c.commerce.adminActivity([resource, tenant]), '内容不存在或无权访问。')
            : null;
        const title = text(body.title ?? old?.title, 'title', 100, true), description = text(body.description ?? old?.description ?? '', 'description', 4000);
        const primary = nonnegative(body.primary_reward ?? Number(old?.primary_reward || 0)), secondary = nonnegative(body.secondary_reward ?? Number(old?.secondary_reward || 0));
        if (old &&
            (primary !== Number(old.primary_reward) ||
                secondary !== Number(old.secondary_reward))) {
            const joined = (await c.commerce.participants([old.id])).rows.length;
            requireValue(!joined, 'activity_started', '已有参与者的活动不可修改奖励金额。', 'conflict');
        }
        const starts = future(body.starts_at ?? old?.starts_at, 'starts_at') || new Date(), ends = future(body.ends_at === null ? null : (body.ends_at ?? old?.ends_at), 'ends_at');
        requireValue(!ends || ends > starts, 'invalid_dates', '结束时间需晚于开始时间。');
        const enabled = 'enabled' in body
            ? bool(body.enabled, 'enabled')
            : (old?.enabled ?? true);
        if (old)
            return (await c.commerce.updateActivity([
                old.id,
                title,
                description,
                primary,
                secondary,
                enabled,
                starts,
                ends,
            ])).rows[0];
        return (await c.commerce.insertActivity([
            id('activity'),
            tenant || text(body.tenant_id || '*', 'tenant_id', 120, true),
            title,
            description,
            primary,
            secondary,
            enabled,
            starts,
            ends,
        ])).rows[0];
    }
}
