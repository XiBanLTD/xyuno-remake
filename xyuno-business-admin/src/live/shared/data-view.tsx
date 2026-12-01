import { MetricHelp } from "./metrics/metric-help";
import { object, type Value } from "../infra/api";
import { display, label } from "./display";

export function DataView({ data, metricHelp }: { data: unknown; metricHelp?: Record<string, string> }) {
  if (Array.isArray(data))
    return (
      <div className="grid gap-3">
        {data.length ? (
          data.map((item, i) => (
            <div key={i} className="rounded border p-3">
              <DataView data={item} />
            </div>
          ))
        ) : (
          <p className="text-muted-foreground">暂无记录</p>
        )}
      </div>
    );
  if (!data || typeof data !== "object")
    return (
      <span className="whitespace-pre-wrap break-words">
        {display(data as Value)}
      </span>
    );
  return (
    <dl className="dialog-fields grid gap-3">
      {Object.entries(object(data))
        .filter(
          ([k]) => !["next_cursor", "next_day", "review_assets"].includes(k),
        )
        .map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-sm text-muted-foreground">{label(k)}{metricHelp?.[k] && <MetricHelp label={label(k)} description={metricHelp[k]} />}</dt>
            <dd className="whitespace-pre-wrap break-words">
              {v && typeof v === "object" ? (
                <details>
                  <summary className="cursor-pointer">
                    查看{label(k)}
                    {Array.isArray(v) ? `（${v.length}）` : ""}
                  </summary>
                  <div className="mt-2 border-l pl-3">
                    <DataView data={v} />
                  </div>
                </details>
              ) : (
                display(v, k)
              )}
            </dd>
          </div>
        ))}
    </dl>
  );
}
