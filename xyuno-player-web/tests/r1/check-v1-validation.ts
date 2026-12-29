// R1：把 make-samples.mjs 生成的作品内容交给 v1 Client 的作品校验与展示预览，记录哪些被拒。
// 直接调用 v1 的 validateContent 与 WorksService.preview（与 POST /works、POST /works/preview 同一代码），
// 不改 v1，不连库。用法：bun run tests/r1/check-v1-validation.ts <样例文件>
import { readFile } from 'node:fs/promises';
import { WorksService, validateContent } from '../../../xyuno-backend/services/xinyuzhou-api/src/business/works/service.ts';

type Sample = { name: string; kind: 'character' | 'story'; title: string; content: Record<string, unknown> };
const samples: Sample[] = JSON.parse(await readFile(process.argv[2] || '', 'utf8'));

function describe(error: unknown) {
  const e = error as { code?: string; message?: string; details?: unknown };
  return { code: e.code, message: e.message, details: e.details };
}

/** 逐个剔除被 v1 判为未知的字段，列出所有因字段名被拒的项。 */
function unknownFields(sample: Sample) {
  const content = structuredClone(sample.content);
  const removed: string[] = [];
  for (;;) {
    try {
      validateContent(sample.kind, structuredClone(content), sample.title);
      return { removed, rest: undefined as ReturnType<typeof describe> | undefined };
    } catch (error) {
      const info = describe(error);
      const field = info.code === 'unknown_field' ? /不支持的字段：(.+)。$/.exec(info.message || '')?.[1] : undefined;
      if (!field || !(field in content)) return { removed, rest: info };
      delete content[field];
      removed.push(field);
    }
  }
}

const rows = [];
for (const sample of samples) {
  const row: Record<string, unknown> = { sample: sample.name, kind: sample.kind };
  try {
    validateContent(sample.kind, structuredClone(sample.content), sample.title);
    row.validate = 'ok';
  } catch (error) {
    row.validate = describe(error);
    row.afterRemovingUnknownFields = unknownFields(sample);
  }
  if (sample.kind === 'character') {
    const works = new WorksService({} as never);
    // 前端预览请求的形状见 store.ts previewRolePresentation：content 只带 presentation 与 variables。
    const request = { kind: 'character', name: sample.title, content: { presentation: sample.content.presentation, variables: sample.content.variables }, text: sample.content.opening };
    try {
      const result = await works.preview({ id: 'acct' } as never, structuredClone(request));
      row.preview = { ok: true, valid: (result as { valid?: boolean }).valid, diagnostics: (result as { diagnostics?: unknown[] }).diagnostics?.length };
    } catch (error) {
      row.preview = describe(error);
    }
  }
  rows.push(row);
}
console.log(JSON.stringify(rows, null, 1));
