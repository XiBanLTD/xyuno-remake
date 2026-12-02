/** Green MultiModalGuard Detail and TextModerationPlus legacy fields; includes console lowerCamel JSON. */
export const auditDimensions = [
    { id: 'contentModeration', name: '内容合规' },
    { id: 'promptAttack', name: '提示词攻击' },
    { id: 'sensitiveData', name: '敏感信息' },
    { id: 'maliciousUrl', name: '恶意链接' },
    { id: 'modelHallucination', name: '模型幻觉' },
] as const;
export type AuditDimensionId = typeof auditDimensions[number]['id'];
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const field = (value: Record<string, unknown>, key: string) => value[key] ?? value[key[0].toLowerCase() + key.slice(1)];
function risk(level: unknown): boolean | undefined {
    if (['high', 'medium', 'low'].includes(String(level))) return true;
    if (level === 'none' || level === 'S0') return false;
    if (typeof level === 'string' && /^S[1-4]$/.test(level)) return true;
    return undefined;
}
export function auditResultEvidence(row: { labels: string | null; scan_result: string | null; raw: Record<string, unknown>; risk_level: string | null }) {
    const labels = new Set<string>();
    const dimensions = new Map<AuditDimensionId, boolean | undefined>();
    const dimensionLabels = new Map<AuditDimensionId, Set<string>>();
    let invalid = false;
    let parsed: Record<string, unknown> | undefined;
    if (row.scan_result) {
        try { parsed = object(JSON.parse(row.scan_result)); invalid = !parsed; }
        catch { invalid = true; }
    }
    const parsedData = parsed ? object(field(parsed, 'Data')) : undefined;
    const roots = [...new Set([row.raw, object(field(row.raw, 'Data')), parsed, parsedData].filter((value): value is Record<string, unknown> => !!value))];
    const add = (label: unknown) => { if (typeof label === 'string' && label.trim() && !['nonlabel','none','normal'].includes(label.trim().toLowerCase())) labels.add(label.trim()); };
    const addDelimited = (value: unknown) => { if (typeof value === 'string') for (const label of value.split(',')) add(label); };
    const observe = (id: AuditDimensionId, detected: boolean | undefined) => {
        if (!dimensions.has(id) || detected === true) dimensions.set(id, detected);
        else if (detected === undefined && dimensions.get(id) !== true) dimensions.set(id, undefined);
    };
    const resultLabels = (results: unknown, parentRisk: boolean | undefined, levelKey = 'Level', dimension?: AuditDimensionId) => {
        if (!Array.isArray(results)) return;
        for (const result of results) {
            const item = object(result);
            if (!item) continue;
            const level = field(item, levelKey);
            if (risk(level) === true || (level === undefined && parentRisk === true)) {
                const label = field(item, 'Label');
                add(label);
                if (dimension && typeof label === 'string') {
                    const values = dimensionLabels.get(dimension) ?? new Set<string>();
                    if (label.trim() && !['nonlabel','none','normal'].includes(label.trim().toLowerCase())) values.add(label.trim());
                    dimensionLabels.set(dimension, values);
                }
            }
        }
    };
    // Historical Labels is a returned list of hits, never text extracted from Content.
    if (risk(row.risk_level) === true) addDelimited(row.labels);
    for (const root of roots) {
        if (risk(row.risk_level) === true) addDelimited(field(root, 'Labels'));
        const detail = field(root, 'Detail');
        if (Array.isArray(detail)) for (const value of detail) {
            const item = object(value);
            if (!item) continue;
            const id = auditDimensions.find(dimension => dimension.id === field(item, 'Type'))?.id;
            const detected = risk(field(item, 'Level'));
            if (id) observe(id, detected);
            resultLabels(field(item, 'Result'), detected, 'Level', id);
        }
        const rootRisk = risk(field(root, 'RiskLevel'));
        // Only the parsed legacy response's Result + RiskLevel pair certifies content compliance.
        // GetScanResult's top-level overall RiskLevel must not be used as its denominator.
        const legacyContent = (root === parsed || root === parsedData) && !Array.isArray(detail) && Array.isArray(field(root, 'Result')) && rootRisk !== undefined;
        if (legacyContent) observe('contentModeration', rootRisk);
        resultLabels(field(root, 'Result'), rootRisk ?? risk(row.risk_level), 'Level', legacyContent ? 'contentModeration' : undefined);
        for (const [levelKey, resultKey, id] of [
            ['AttackLevel', 'AttackResult', 'promptAttack'],
            ['SensitiveLevel', 'SensitiveResult', 'sensitiveData'],
            ['MaliciousUrlLevel', 'MaliciousUrlResult', 'maliciousUrl'],
        ] as const) {
            const detected = risk(field(root, levelKey));
            if (!dimensions.has(id) && detected !== undefined) observe(id, detected);
            resultLabels(field(root, resultKey), detected, levelKey, id);
        }
    }
    return { labels: [...labels], dimensions, dimension_labels: dimensionLabels, invalid_scan_result: invalid };
}

/** Only documented service codes establish an input/output scene; all other services stay unclassified. */
export function auditRequestStage(serviceCode:string):'input'|'output'|'unknown' {
    if (['query_security_check_pro','query_security_check'].includes(serviceCode)) return 'input';
    if (['response_security_check_pro','response_security_check'].includes(serviceCode)) return 'output';
    return 'unknown';
}
