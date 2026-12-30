import type { ProductDispatchUnit, ProductDispatchRequest, ProductDispatchScope } from '../ports/product-dispatch.js';
import { runMutation } from '../idempotency/mutation.js';
export class ProductDispatch {
    constructor(private readonly unit: ProductDispatchUnit) { }
    execute(request: ProductDispatchRequest): Promise<unknown> {
        if (request.heartbeat)
            return this.unit.transaction(async (scope) => { await scope.enforce('read'); const result = await scope.activity(); await scope.presence(); return request.eventHint ? { ...(result as object), event_cursor: await scope.eventCursor() } : result; });
        const run = async (scope: ProductDispatchScope) => { const safety = await scope.enforce(request.accessKind); if (request.library)
            await scope.migrateLibrary(); return scope.invoke(safety); };
        if (request.read)
            return request.directRead ? this.unit.read(run) : this.unit.transaction(run, request.snapshot);
        return runMutation({ run: operation => this.unit.transaction(scope => operation({ idempotency: scope.idempotency, perform: () => run(scope) })) }, request.account.id, request.requestId, request.fingerprint);
    }
}
