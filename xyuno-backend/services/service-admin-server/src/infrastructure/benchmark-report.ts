import { parseLegacyJson } from './legacy-json.js';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { BenchmarkReportRepository } from '../ports/inspection.js';
export class FileBenchmarkReportRepository implements BenchmarkReportRepository {
    constructor(private readonly filename: string) { }
    async read(): Promise<unknown> {
        if (!existsSync(this.filename))
            return undefined;
        const bytes = await readFile(this.filename);
        let text: string;
        try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        }
        catch {
            throw new SyntaxError('Invalid UTF-8 report');
        }
        return parseLegacyJson(text) as unknown;
    }
}
