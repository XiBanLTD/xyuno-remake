import {join} from 'node:path';
import type {Pool} from 'pg';
import type {JournalDatabase} from '../data/synchronization-journal.js';
import {PgPreviewRepository,SqlitePreviewRoutes} from '../data/preview-repository.js';
import {LocalPreviewFiles} from '../infrastructure/preview-files.js';
import {WebSocketPreviewSynthesizer,FfmpegPreviewDecoder,type FfmpegRunner} from '../infrastructure/preview-synthesis.js';
import {VoicePreviewService} from '../business/voice-preview.js';
import {PreviewRoutes} from '../business/preview-routes.js';
import type {SynchronizationResources} from '../business/synchronization/resources.js';
import type {VoicesService} from '../business/voices.js';
import type {ApplicationSkService} from '../business/application-sk.js';
import type {PreviewConfiguration} from '../ports/voice-preview.js';
export interface PreviewRuntimeConfiguration extends PreviewConfiguration {stateDirectory:string;taskStateDirectory?:string;billingSchema?:string;websocketUrl?:string;ffmpegRunner?:FfmpegRunner;}
/** Creation does not recover state. The outer control-plane singleton owns initialize(). */
export function createPreviewServices(pool:Pool,sqlite:JournalDatabase,resources:SynchronizationResources,config:PreviewRuntimeConfiguration,voices:VoicesService,applications:ApplicationSkService){
 const files=new LocalPreviewFiles(join(config.stateDirectory,'voice-previews'),config.taskStateDirectory||join(config.stateDirectory,'task-states'));
 const routes=new PreviewRoutes(resources,new SqlitePreviewRoutes(sqlite),files,config);
 const preview=new VoicePreviewService(new PgPreviewRepository(pool,config.billingSchema),routes,{
  resolve:key=>applications.resolve(null,key),
  eligiblePlan:async actor=>{await resources.access.activeDealer(actor.id);},
  voices:async actor=>{const value=await voices.view(actor);return {voices:(value.voices||[]).map(row=>({code:String(row.code)}))};},
 },new WebSocketPreviewSynthesizer(new FfmpegPreviewDecoder(config.ffmpegRunner),config.websocketUrl));
 return {preview,routes,files,initialize:()=>preview.initialize(),startCleanup:()=>preview.startCleanup(),close:()=>preview.close()};
}
