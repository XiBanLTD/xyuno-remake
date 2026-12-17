import type { Database } from '../data/database.js';
import { PgModelSignalRepository } from '../data/repositories/model-signals.js';
import { ModelSignalReader, upstreamFailures } from '../business/inference/model-signals.js';

const databaseReaders = new WeakMap<Database, ModelSignalReader>();
/** Both authorized HTTP consumers share the same tenant snapshot and in-flight query. */
export function modelSignalReaderForDatabase(db: Database): ModelSignalReader {
    let reader = databaseReaders.get(db);
    if (!reader) {
        reader = new ModelSignalReader(new PgModelSignalRepository(db, upstreamFailures));
        databaseReaders.set(db, reader);
    }
    return reader;
}
