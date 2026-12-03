import { readFileSync } from 'node:fs';
import type { SimulatedResources } from '../business/simulated-resources.js';

export function readSimulatedResources(filename: string): SimulatedResources {
    const data = JSON.parse(readFileSync(filename, 'utf8')) as SimulatedResources;
    if (data.kind !== 'SIMULATED' || typeof data.seed !== 'string' || !Array.isArray(data.voices) || !Array.isArray(data.bindings) ||
        data.voices.some(row => !row || ['code', 'name', 'model', 'creator_id'].some(key => typeof row[key as keyof typeof row] !== 'string') || typeof row.shared !== 'boolean') ||
        data.bindings.some(row => !row || ['id', 'kind', 'status', 'tenant_id', 'device_id', 'voice', 'binding_status', 'message'].some(key => typeof row[key as keyof typeof row] !== 'string') || !Array.isArray(row.operations)))
        throw Error('Simulated resource file must contain explicitly marked SIMULATED voice and binding records');
    return data;
}
