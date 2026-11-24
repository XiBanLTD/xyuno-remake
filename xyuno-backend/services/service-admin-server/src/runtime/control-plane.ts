import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { Pool } from 'pg';
import type { ManagementReads } from '../api/app.js';
import { NativeFileLock } from '../infrastructure/native-file-lock.js';
import { ReentrantAdmissionLock } from '../infrastructure/admission-lock.js';
import { HttpResourceManager } from '../infrastructure/resource-manager.js';
import { SqliteSynchronizationJournal, type JournalDatabase } from '../data/synchronization-journal.js';
import { PgSynchronizationStore } from '../data/synchronization-store.js';
import { BusinessSyncStore } from '../business/synchronization/store.js';
import { PgSynchronizationAccess } from '../data/synchronization-access.js';
import { BusinessSynchronizationAccess } from '../business/synchronization/access.js';
import { SynchronizationResources } from '../business/synchronization/resources.js';
import { OperationsService } from '../business/synchronization/operations.js';
import { SynchronizationService } from '../business/synchronization/service.js';
import { createPlatformServices, type PlatformConfiguration } from './platform.js';
import type { PublicResponseCleaner } from '../ports/bootstrap.js';
import { AuditRangeService } from '../business/audit-range.js';
import { PgAndSqliteAuditRangeRepository } from '../data/audit-range-repository.js';
import { AuditService } from '../business/audit.js';
import { PgAndSqliteAuditRepository } from '../data/audit-repository.js';
import { DatabaseInspectionService } from '../business/database-inspection.js';
import { ReadonlyDatabaseInspectionRepository, type InspectionSqlite } from '../data/database-inspection-repository.js';
import OSS from 'ali-oss';
import { VoicesService } from '../business/voices.js';
import { PgVoicesRepository } from '../data/voices-repository.js';
import { SqliteVoiceUpstreamReferences } from '../data/voice-upstream-references.js';
import { OssVoiceUploads } from '../infrastructure/voice-uploads.js';
import { FfprobeVoiceAudioValidator } from '../infrastructure/voice-audio.js';
import { RoleImagesService } from '../business/role-images.js';
import { PgRoleImageRepository } from '../data/role-image-repository.js';
import { SharpRoleImageNormalizer } from '../infrastructure/role-image-normalizer.js';
import { OssRoleImageStorage } from '../infrastructure/role-image-storage.js';
import { createPreviewServices, type PreviewRuntimeConfiguration } from './preview.js';
import { legacyGuide } from '../infrastructure/legacy-guide.js';
import { VoiceCatalogService } from '../business/voice-catalog.js';
import { CatalogService } from '../business/catalog.js';
import { PgCatalogRepository } from '../data/catalog-repository.js';
import { SqliteSnapshotRepository } from '../data/snapshot-repository.js';
import { InspectionService } from '../business/inspection.js';
import { PgSyncRepository } from '../data/sync-repository.js';
import { FileBenchmarkReportRepository } from '../infrastructure/benchmark-report.js';
import { createBusinessVoices } from './business-voices.js';

export interface ControlPlaneConfiguration {
    stateDirectory: string;
    sqlitePath: string;
    namespace: string;
    resourceManager: { appId: string; appKey: string; baseUrl?: string; timeoutMs?: number };
    pairs: { sn: string; license: string }[];
    sku: string;
    appCode: string;
    customVariable: string;
    platform: PlatformConfiguration;
    voices: { systemCodes: string[]; presets?: Record<string, string>; cloningEnabled?: boolean };
    oss?: Parameters<typeof OssVoiceUploads.fromConfiguration>[0];
    preview: Omit<PreviewRuntimeConfiguration, 'stateDirectory'>;
    benchmarkReportPath: string;
    businessVoices: { lazyVoice: boolean; snapshotVoice: boolean };
}
export function createControlPlane(pool: Pool, config: ControlPlaneConfiguration, cleaner: PublicResponseCleaner) {
    mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
    const lock = NativeFileLock.tryAcquire(join(config.stateDirectory, 'instance.lock'));
    if (!lock) throw Error('已有管理端使用此状态目录。');
    let db: JournalDatabase | undefined;
    let inspectionDb: (InspectionSqlite & { close(): void }) | undefined;
    try {
        const { Database } = createRequire(import.meta.url)('bun:sqlite');
        db = new Database(config.sqlitePath) as JournalDatabase;
        inspectionDb = new Database(config.sqlitePath, { readonly: true }) as InspectionSqlite & { close(): void };
        const journal = new SqliteSynchronizationJournal(db, config.namespace);
        const manager = new HttpResourceManager(config.resourceManager.appId, config.resourceManager.appKey, config.resourceManager.baseUrl, config.resourceManager.timeoutMs);
        const store = new BusinessSyncStore(new PgSynchronizationStore(pool, config.namespace));
        const resources = new SynchronizationResources(manager, journal, new BusinessSynchronizationAccess(new PgSynchronizationAccess(pool)), { ...config, clean: cleaner.clean.bind(cleaner) });
        const admission = new ReentrantAdmissionLock();
        let synchronization: SynchronizationService;
        const operations = new OperationsService(resources, store, new ReentrantAdmissionLock(), admission, () => synchronization.active());
        synchronization = new SynchronizationService(resources, store, admission, operations);
        const platform = createPlatformServices(pool, config.platform, synchronization);
        const ossConfig = config.oss;
        const bucket = ossConfig ? new OSS({ ...ossConfig, endpoint: (ossConfig.endpoint ?? 'https://oss-cn-beijing.aliyuncs.com').replace(/^http:/, 'https:'), bucket: ossConfig.bucket ?? 'xinbanapp-download', timeout: 30000, secure: true }) : undefined;
        let previewServices: ReturnType<typeof createPreviewServices>;
        const voiceRepository = new PgVoicesRepository(pool);
        const voices = new VoicesService(voiceRepository, {
            ...config.voices, manager, upstreamReferences: new SqliteVoiceUpstreamReferences(db),
            uploads: bucket ? new OssVoiceUploads(bucket, ossConfig?.prefix) : undefined,
            audio: new FfprobeVoiceAudioValidator(),
            prepareDelete: code => previewServices.preview.detachVoice(code),
        });
        previewServices = createPreviewServices(pool, db, resources, { ...config.preview, stateDirectory: config.stateDirectory }, voices, platform.applications);
        const business = createBusinessVoices({ pool, resources, sync: synchronization, operations, previewFiles: previewServices.files, preview: previewServices.preview, registry: voices, apps: platform.applications, config: config.businessVoices });
        const roleImages = new RoleImagesService(new PgRoleImageRepository(pool), key => platform.applications.resolve(key), new SharpRoleImageNormalizer(), bucket ? new OssRoleImageStorage(bucket) : undefined);
        const reads: ManagementReads = {
            ...platform, synchronization, operations, voices, roleImages, preview: previewServices.preview, guide: legacyGuide, businessVoices: business.businessVoices,
            voiceCatalog: new VoiceCatalogService(voices, previewServices.preview, journal, resources.sns, config.appCode, config.voices.systemCodes),
            catalog: new CatalogService(new PgCatalogRepository(pool, config.namespace), new SqliteSnapshotRepository(db, config.namespace), { configuredSns: resources.sns, defaultAppCode: config.appCode }),
            inspection: new InspectionService(new PgSyncRepository(pool), new FileBenchmarkReportRepository(config.benchmarkReportPath)),
            audit: new AuditService(new PgAndSqliteAuditRepository(pool, inspectionDb)),
            auditRange: new AuditRangeService(new PgAndSqliteAuditRangeRepository(pool, inspectionDb)),
            database: new DatabaseInspectionService(new ReadonlyDatabaseInspectionRepository(pool, inspectionDb)),
        };
        const ready = (async () => { await platform.registration.initialize(); await journal.initialize(); await synchronization.recover(); await voiceRepository.initialize(); await voices.recover(); await previewServices.initialize(); await business.initialize(); voices.startCleanup(); previewServices.startCleanup(); })();
        // The caller awaits this before listening; also mark handled for construction errors.
        void ready.catch(() => {});
        return { reads, ready, async close() {
            try { await ready; await business.close(); await voices.close(); await previewServices.close(); await synchronization.close(); }
            finally { inspectionDb?.close(); db?.close(); lock.release(); }
        } };
    } catch (error) { inspectionDb?.close(); db?.close(); lock.release(); throw error; }
}
