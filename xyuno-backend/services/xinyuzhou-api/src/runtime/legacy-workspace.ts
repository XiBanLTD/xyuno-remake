import { statSync } from 'node:fs';
import { SqliteLegacySourceUnit } from '../data/legacy-source.js';
import { LegacyWorkspaceSource } from '../business/workspace/legacy-source.js';
export function legacyWorkspaceSource({ legacyDatabase, legacyMode }: {
    legacyDatabase?: string;
    legacyMode?: string;
} = {}) {
    if (legacyDatabase && legacyMode === 'none')
        throw new Error('Choose a legacy database or legacy mode none, not both');
    if (legacyMode && legacyMode !== 'none')
        throw new Error('XINYUZHOU_LEGACY_MODE must be none or unset');
    if (legacyMode === 'none')
        return { absent: true, read: undefined, close() { } };
    if (!legacyDatabase)
        return { read: undefined, close() { } };
    if (!statSync(legacyDatabase).isFile())
        throw new Error('Legacy database must be an existing file');
    const service = new LegacyWorkspaceSource(new SqliteLegacySourceUnit(legacyDatabase));
    return { read: (tokenHash: string) => service.read(tokenHash), close: () => service.close() };
}
