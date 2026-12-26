export type FailureConversion = <T>(run: () => Promise<T>) => Promise<T>;
type Method = (...args: unknown[]) => Promise<unknown>;
// Wrap every port method of a data repository with one failure conversion.
// The port keys are listed explicitly (the prototype is never walked), so a port
// change fails to compile here instead of silently dropping or adding a method.
export function mapRepository<P extends object>(source: P, keys: Record<keyof P, true>, convert: FailureConversion): P {
    const mapped: Record<string, Method> = {};
    for (const key of Object.keys(keys))
        mapped[key] = (...args) => convert(() => (source[key as keyof P] as Method).apply(source, args));
    return mapped as P;
}
