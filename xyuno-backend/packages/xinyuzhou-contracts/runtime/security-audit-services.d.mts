export const auditInputServices: readonly string[];
export const auditOutputServices: readonly string[];
export function auditRequestStage(serviceCode: string): "input" | "output" | "unknown";
