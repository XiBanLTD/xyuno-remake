import { caseEvidenceDigest } from "../../shared/case-archive.js";
import { assessGuardrail } from "../moderation/routing.js";
import { imageIds } from "../assets/images.js";
import type { JsonObject } from "../ports/case-archive.js";
import type { FrozenCheck, FrozenJob, FrozenMedia, FrozenModerationStore, FrozenPolicyReader, FrozenScene } from "../ports/frozen-moderation.js";
import type { CaseArchiveEvent } from "../../shared/case-archive.js";
import type { Snapshot } from "../ports/works.js";

type Item = { name: string; modality: FrozenCheck["modality"]; value: string };
export function frozenScene(evidence: JsonObject): FrozenScene {
  return evidence.source === "generation" ? "external_delivery" : "public_work";
}

const workFields = ["subtitle","introduction","identity","personality","scenario","opening","before","after","prompt",
  "characterName","authorNote","storyTitle","storyIntro","plotRules","postHistoryInstruction","replyStyle","innerOs","outputRules"];
const structuredFields = ["presentation","variables","thinkingPhrases","player","supportingRoles","protagonists","displayRules",
  "commands","tags","storyTags"];
const storyTextFields = ["title","intro","opening","outputRules","plotRules","postHistoryInstruction","replyStyle"];
export function frozenItems(evidence: JsonObject): Item[] {
  const items: Item[] = [];
  function add(name: string, modality: Item["modality"], value: unknown) {
    if (typeof value === "string" && value.trim()) items.push({ name, modality, value });
  }
  if (frozenScene(evidence) === "external_delivery") {
    for (const field of ["input_text", "generated_text"]) add(field,"text",evidence[field]);
    for (const field of ["input_images","generated_images"]) {
      const ids = evidence[field];
      if (Array.isArray(ids)) ids.forEach((id,i) => add(field+"."+i,"image",id));
    }
    if (Array.isArray(evidence.generated_audio))
      evidence.generated_audio.forEach((id,i)=>add("generated_audio."+i,"audio",id));
  } else {
    function work(snapshot: Snapshot, path: string) {
      add(path+".name","text",snapshot.name);
      const content = snapshot.content;
      if (!content) return;
      for (const field of workFields) add(path+"."+field,"text",content[field]);
      // Chapters and presentation can contain nested authored material. Every nonempty
      // serialized item is subject to the same full-length limit as standalone text.
      for (const [i, chapter] of (content.chapters ?? []).entries()) add(path+".chapters."+i,"text",JSON.stringify(chapter));
      for (const field of structuredFields)
        if (content[field]!==undefined) add(path+"."+field,"text",JSON.stringify(content[field]));
      // Every story line is separate authored material, not a copy of the root fields.
      if (Array.isArray(content.stories))
        for (const [i, story] of (content.stories as Record<string, unknown>[]).entries()) {
          for (const field of storyTextFields) add(path+".stories."+i+"."+field,"text",story?.[field]);
          if (story?.presentation !== undefined) add(path+".stories."+i+".presentation","text",JSON.stringify(story.presentation));
        }
      for (const [i, role] of (content.cast ?? []).entries()) work(role,path+".cast."+i);
      if (content.cover && !imageIds(content).some(id=>content.cover===id || content.cover?.endsWith("/"+id)))
        add(path+".cover","unsupported",content.cover);
    }
    if (evidence.snapshot && typeof evidence.snapshot === "object") {
      const snapshot = evidence.snapshot as Snapshot;
      work(snapshot,"snapshot");
      imageIds(snapshot.content).forEach((id,i) => add("snapshot.images."+i,"image",id));
    }
  }
  return items.length <= 256 ? items : [
    ...items.slice(0,255), { name:"coverage_limit", modality:"unsupported", value:"" },
  ];
}

export interface FrozenDetector {
  check(input: { serviceCode: string; dataId: string; content: { text?: string; imageUrl?: string }; signal: AbortSignal }, job:FrozenJob): Promise<NonNullable<FrozenCheck["result"]>>;
  submitAudio?(input:{dataId:string;audioUrl:string;signal:AbortSignal},job:FrozenJob):
    Promise<{taskId:string|null;result:NonNullable<FrozenCheck["result"]>}>;
  audioResult?(input:{taskId:string;signal:AbortSignal}): Promise<NonNullable<FrozenCheck["result"]> & {pending?:boolean}>;
}

export class FrozenModeration {
  constructor(
    private readonly store: FrozenModerationStore,
    private readonly policy: FrozenPolicyReader,
    private readonly detector: FrozenDetector,
    private readonly media: (job: FrozenJob, ids: string[]) => Promise<Record<string, FrozenMedia>>,
    private readonly receive: (event: CaseArchiveEvent) => Promise<void>,
  ) {}

  async drain(keepRunning: () => boolean) {
    const deadline = performance.now() + 750;
    // The scheduler owns these four lanes. Each lane holds just one job lease,
    // and each detector call still uses the shared provider admission budget.
    const results = await Promise.allSettled(Array.from({length:4},()=>this.consume(deadline,keepRunning)));
    const failures = results.flatMap(result=>result.status==="rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures,"Frozen moderation batch failed");
  }

  private async consume(deadline: number, keepRunning: () => boolean) {
    for (let count = 0; count < 32 && keepRunning() && performance.now() < deadline; count++) {
      const job = await this.store.take();
      if (!job) return;
      await this.runJob(job);
    }
  }

  private async runJob(job: FrozenJob) {
    const scene = frozenScene(job.evidence);
    const current = await this.policy(job.tenant_id,scene);
    if (!job.results && (!job.active || current?.version !== job.policy.version || current.mode !== job.policy.mode)) {
      await this.store.finish(job,null,[]);
      return;
    }
    const checks = job.results ?? await this.scan(job);
    const timestamp = job.checked_at ?? await this.store.record(job,checks);
    if (!timestamp) return;
    if (checks.some(check=>check.taskId)) {
      if (!job.checked_at) {
        await this.store.defer(job,checks);
        return;
      }
      const pollLimit = Date.now() - Date.parse(timestamp) >= 10*60*1000;
      const signal=AbortSignal.timeout(job.policy.timeout_ms);
      for (const check of checks) {
        if (!check.taskId) continue;
        let result:Awaited<ReturnType<NonNullable<FrozenDetector['audioResult']>>>|undefined;
        try {
          if(!signal.aborted) result = await this.detector.audioResult?.({taskId:check.taskId,signal});
        } catch { /* Keep the task ID for a read-only poll after a transport failure. */ }
        if ((!result || result.pending || result.failure_reason) && !pollLimit && this.detector.audioResult) continue;
        if (result) {
          check.result = result;
          check.assessment = assessGuardrail(result,"audio_security_check");
        }
        check.reason = check.assessment?.level ? undefined : "audio_result_unconfirmed";
        delete check.taskId;
      }
      if (checks.some(check=>check.taskId)) {
        await this.store.defer(job,checks);
        return;
      }
      if (!await this.store.finalizeChecks(job,checks)) return;
    }
    const event: CaseArchiveEvent = {
      event_id: job.id, case_id: job.case_id, attempt_id: job.attempt_id, domain: "review",
      tenant_id: job.tenant_id, account_id: job.account_id, version: job.source_version, status: "pending",
      submitted_at: job.submitted_at, recorded_at: timestamp, evidence: {}, outcome: {},
      ai_evidence: {
        moderation: {
          schema_version: 1, frozen_digest: caseEvidenceDigest(job.evidence), policy_version: job.policy.version,
          mode: job.policy.mode, assessments: checks.map(check => check.assessment),
        },
        items: checks.map(({ item, modality, reason, result }) => ({ item, modality, reason, request_id: result?.request_id })),
      },
    };
    await this.receive(event);
    await this.store.finish(job,event,checks);
  }

  private async scan(job: FrozenJob): Promise<FrozenCheck[]> {
    const items = frozenItems(job.evidence);
    if (!items.length) return [{ item:"snapshot", modality:"unsupported", service_code:null, assessment:null, reason:"missing_material" }];
    if (job.stale) return items.map(({ name, modality }) => ({
      item:name, modality, service_code:job.audio_tasks[name]?"audio_security_check":null, assessment:null,
      reason:"previous_attempt_unconfirmed",taskId:job.audio_tasks[name],
    }));
    const mediaIds = [...new Set(items.filter(item=>item.modality==="image"||item.modality==="audio").map(item=>item.value))];
    // Every request in this batch shares one processing deadline, within the database lease.
    const signal = AbortSignal.timeout(job.policy.timeout_ms);
    const media = mediaIds.length ? await this.media(job,mediaIds).catch(() => ({} as Record<string,FrozenMedia>)) : {};
    const checks: FrozenCheck[] = [];
    for (const item of items) {
      const check: FrozenCheck = { item:item.name, modality:item.modality, service_code:null, assessment:null };
      let content: { text?: string; imageUrl?: string };
      if (signal.aborted) check.reason = "batch_timeout";
      else if (item.modality === "text" && [...item.value].length <= 2000) {
        check.service_code = "response_security_check_pro";
        content = { text:item.value };
      } else if (item.modality === "audio") {
        const asset = media[item.value], url = asset && URL.parse(asset.url);
        if (asset && asset.bytes>44 && asset.bytes<=5*1024*1024 && asset.mime==="audio/wav" &&
            url?.protocol==="https:" && !url.username && !url.password && this.detector.submitAudio && this.detector.audioResult) {
          check.service_code = "audio_security_check";
          try {
            const submitted = await this.detector.submitAudio({dataId:caseEvidenceDigest([job.id,item.name]),audioUrl:asset.url,signal},job);
            check.result = submitted.result;
            if (submitted.taskId) {
              await this.store.saveAudioTask(job,item.name,submitted.taskId);
              check.taskId=submitted.taskId;
            } else check.reason=submitted.result.failure_reason ?? "audio_submission_unconfirmed";
          } catch { check.reason="audio_submission_unconfirmed"; }
        } else check.reason="missing_authorization_or_unsupported_audio";
        checks.push(check);
        continue;
      } else if (item.modality === "image") {
        const asset = media[item.value];
        if (asset && asset.bytes > 0 && asset.bytes <= 10*1024*1024 && /^image\/(jpeg|png|webp|gif)$/.test(asset.mime)) {
          const url = URL.parse(asset.url);
          if (url?.protocol==="https:" && !url.username && !url.password) {
            check.service_code = "text_img_security_check";
            content = { imageUrl:asset.url };
          }
        }
        if (!check.service_code) check.reason = "missing_authorization_or_unsupported_image";
      } else check.reason = item.modality === "text" ? "text_limit" : "unsupported_material";
      if (check.service_code) {
        try {
          check.result = await this.detector.check({
            serviceCode:check.service_code, dataId:caseEvidenceDigest([job.id,item.name]), content:content!, signal,
          },job);
          check.assessment = assessGuardrail(check.result,check.service_code);
          if (check.assessment.level === null) check.reason = check.result.failure_reason ?? "provider_unconfirmed";
        } catch { check.reason = signal.aborted ? "batch_timeout" : "provider_unconfirmed"; }
      }
      checks.push(check);
    }
    return checks;
  }
}
