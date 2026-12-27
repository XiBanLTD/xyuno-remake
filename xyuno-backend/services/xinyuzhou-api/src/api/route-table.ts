/**
 * Ordered route table split into segments.
 *
 * Routes are tried in declaration order; the first route whose predicate holds runs its handler.
 * A handler may return `unmatched` to hand the request to the next route (the old "not mine" `undefined`).
 * A segment gate runs once when the runner reaches the segment, that is, only for requests that no earlier
 * segment handled. It carries the checks that used to sit between two `if` blocks.
 *
 * This is deliberately not Express Router: the method and path reach handlers byte for byte
 * (idempotency fingerprints and signatures depend on them), and HEAD, OPTIONS, case, trailing slash,
 * double slash and decoding keep the behaviour of the code the tables replaced.
 */
export const unmatched = Symbol('unmatched');
export interface Route<C> {
    match(context: C): boolean;
    handle(context: C): unknown;
}
export interface Segment<C> {
    name: string;
    gate?(context: C): void | Promise<void>;
    routes: readonly Route<C>[];
}
export const when = <C>(match: (context: C) => boolean, handle: (context: C) => unknown): Route<C> => ({ match, handle });
export const orUnmatched = (result: unknown) => result === undefined ? unmatched : result;
/** Wraps a handler whose `undefined` result means "not this handler's request". */
export const declining = <C>(handle: (context: C) => unknown) => async (context: C) => orUnmatched(await handle(context));
export async function runSegments<C>(segments: readonly Segment<C>[], context: C): Promise<unknown> {
    for (const segment of segments) {
        await segment.gate?.(context);
        for (const candidate of segment.routes) {
            if (!candidate.match(context))
                continue;
            const result = await candidate.handle(context);
            if (result !== unmatched)
                return result;
        }
    }
    return unmatched;
}
/** Picks the first matching route of a gate-free table synchronously; for pure lookups such as naming an operation. */
export function select<C>(routes: readonly Route<C>[], context: C): unknown {
    for (const candidate of routes) {
        if (candidate.match(context))
            return candidate.handle(context);
    }
    return unmatched;
}
