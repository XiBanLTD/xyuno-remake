import { ProviderIcon } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { rows, str, type Row } from "../../infra/api";
import { display } from "../../shared/display";
import { channelName } from "./billing-display";
import { numberText, percent } from "../analytics/statistics-summary";

const providers = ["deepseek", "qwen", "lingxin", "kimi"];

export function ProviderMonitor({data, channel, select}: {
  data: Row;
  channel?: string;
  select: (channel?: string) => void;
}) {
  const groups = new Map(rows(data.by_channel).map(row => [str(row.key), row]));
  const visible = channel ? channel.split(",") : [...new Set([...providers, ...groups.keys()])];
  return <section aria-label="服务商用量监控" className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between">
      <div><h2 className="text-lg font-semibold">服务商用量监控</h2>
        {!!data.as_of && <p className="text-xs text-muted-foreground">统计截至 {display(data.as_of, "updated_at")}（北京时间）</p>}
      </div>
      {channel && <Button variant="outline" size="sm" onClick={() => select()}>查看全部服务商</Button>}
    </div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {visible.map(provider => {
        const usage = groups.get(provider);
        return <article key={provider} className="min-w-0 rounded-xl border bg-card p-4">
          <h3 className="flex items-center gap-2 font-semibold"><ProviderIcon vendor={provider} size={20} />{channelName(provider)}</h3>
          {usage ? <dl className="my-3 space-y-1 text-sm">
            {[
              ["请求数", numberText(usage.request_count)],
              ["已知输入 / 输出 Token", numberText(usage.input_tokens) + " / " + numberText(usage.output_tokens)],
              ["Token 记录覆盖率", percent(usage.coverage_pct)],
              ["待补用量 / 待核对", numberText(usage.pending_usage_count) + " / " + numberText(usage.pending_reconcile_count)],
            ].map(([label,value]) => <div key={label} className="flex flex-wrap justify-between gap-x-2">
              <dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{value}</dd>
            </div>)}
          </dl> : <p className="my-3 text-sm text-muted-foreground">当前筛选范围无调用记录</p>}
          {usage && channel !== provider && <Button variant="outline" size="sm" onClick={() => select(provider)}>查看服务商用量</Button>}
        </article>;
      })}
    </div>
  </section>;
}
