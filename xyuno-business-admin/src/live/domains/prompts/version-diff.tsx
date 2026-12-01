import { promptFieldLabel } from './field-labels';
import { diffPrompt } from '../../../../../xyuno-backend/packages/xinyuzhou-contracts/runtime/prompt-config.mjs';
import { promptLineDiff, samePromptData, sectionChanges, type PromptContent, type PromptSection } from './editor-model';

function configurationText(value: unknown, path: string) {
  if (value === undefined) return '（未设置）';
  if (path === 'configText' && typeof value === 'string') {
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; }
  }
  return JSON.stringify(value, null, 2);
}
function SectionSettings({ section }: { section?: PromptSection }) {
  return section ? <span>{section.enabled ? '启用' : '停用'} · {section.includeTitle ? `输出 ${section.headingLevel} 级标题` : '不输出标题'}</span> : <span>无此段落</span>;
}
export function PromptVersionDiff({ before, after, beforeLabel, afterLabel }: { before: PromptContent; after: PromptContent; beforeLabel: string; afterLabel: string }) {
  const changes = sectionChanges(before, after);
  const ids = [...after.sections.map(s => s.id), ...before.sections.filter(s => !after.sections.some(n => n.id === s.id)).map(s => s.id)];
  const configuration = diffPrompt({ ...before, sections: [] }, { ...after, sections: [] });
  return <div className="prompt-version-diff grid min-w-0 gap-3">
    <h4 className="font-medium">差异（{beforeLabel} → {afterLabel}）</h4>
    <p className="text-xs text-muted-foreground">逐行对照正文；顺序、变量和配置变化单独列出。</p>
    {changes.length === 0 && <p className="text-sm">内容相同。</p>}
    {ids.map(id => {
      const old = before.sections.find(s => s.id === id), next = after.sections.find(s => s.id === id);
      const oldIndex = before.sections.findIndex(s => s.id === id), nextIndex = after.sections.findIndex(s => s.id === id);
      const moved = old && next && oldIndex !== nextIndex;
      const same = samePromptData(old, next) && !moved;
      return <details key={id} className="prompt-diff-section" open={same ? undefined : true}>
        <summary><strong>{next?.title || old?.title || '未命名段落'}</strong><span>{!old ? '新增段落' : !next ? '删除段落' : same ? '未变化' : old.body === next.body ? '正文未变化' : '正文修改'}{moved ? ` · 顺序 ${oldIndex + 1} → ${nextIndex + 1}` : ''}</span></summary>
        <div className="prompt-diff-pair prompt-diff-heading"><div>{beforeLabel} · {old ? `第 ${oldIndex + 1} 段：${old.title}` : '无此段落'}<small><SectionSettings section={old} /></small></div><div>{afterLabel} · {next ? `第 ${nextIndex + 1} 段：${next.title}` : '无此段落'}<small><SectionSettings section={next} /></small></div></div>
        {old?.body === next?.body ? <p className="p-3 text-xs text-muted-foreground">正文未变化。</p> : <div className="prompt-diff-lines" role="table" aria-label={`${next?.title || old?.title} 正文逐行差异`}>
          {promptLineDiff(old?.body ?? '', next?.body ?? '').map((line, index) => <div key={index} role="row" className={`prompt-diff-pair prompt-diff-${!old ? 'added' : !next ? 'removed' : line.kind}`}>
            <div role="cell"><span className="prompt-diff-number">{old ? line.beforeLine : ''}</span><span className="prompt-diff-sign">{line.kind === 'same' ? '' : line.beforeLine && old ? next && line.kind === 'changed' ? '修改' : '删除' : ''}</span><code>{old ? line.before : ''}</code></div>
            <div role="cell"><span className="prompt-diff-number">{next ? line.afterLine : ''}</span><span className="prompt-diff-sign">{line.kind === 'same' ? '' : line.afterLine && next ? old && line.kind === 'changed' ? '修改' : '新增' : ''}</span><code>{next ? line.after : ''}</code></div>
          </div>)}
        </div>}
      </details>;
    })}
    <details className="prompt-diff-section" open={configuration.length > 0}>
      <summary><strong>变量定义与配套配置</strong><span>{configuration.length ? `${configuration.length} 项字段变化` : '未变化'}</span></summary>
      {configuration.map((difference, index) => <div key={index} className="p-3"><h5 className="mb-2 break-all text-xs font-medium">{promptFieldLabel(difference.path, after, before)}</h5><details className="mb-2 text-xs text-muted-foreground"><summary>字段路径</summary><code className="break-all">{difference.path}</code></details><div className="prompt-diff-pair prompt-config-diff"><div><small>{beforeLabel}</small><pre tabIndex={0}>{configurationText(difference.before, difference.path)}</pre></div><div><small>{afterLabel}</small><pre tabIndex={0}>{configurationText(difference.after, difference.path)}</pre></div></div></div>)}
      {!configuration.length && <p className="p-3 text-xs text-muted-foreground">变量定义与配套配置未变化。</p>}
    </details>
  </div>;
}
