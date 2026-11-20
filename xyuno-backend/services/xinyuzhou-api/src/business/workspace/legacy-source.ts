import type { LegacySourceUnit } from '../ports/legacy-source.js';
export class LegacyWorkspaceSource {
    constructor(private readonly unit: LegacySourceUnit) { }
    read(tokenHash: string) {
        if (!/^[a-f0-9]{64}$/.test(tokenHash))
            throw new Error('Invalid workspace owner digest');
        return this.unit.transaction(repository => {
            const row = repository.find(tokenHash);
            const value = row ? { state: JSON.parse(row.state) as unknown, revision: row.revision } : null;
            repository.freeze(tokenHash);
            return value;
        });
    }
    close() { this.unit.close(); }
}
