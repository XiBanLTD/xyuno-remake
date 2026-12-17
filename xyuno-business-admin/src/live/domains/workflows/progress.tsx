import { cn } from "@/lib/utils";

const steps = ["提交", "领取", "审核", "执行", "完成"] as const;
type Mark = "done" | "current" | "warning" | "danger" | "todo";

// Which step each state is on and how that step reads. An unknown result is never shown as finished.
const positions: Record<string, { at: number; mark: Mark; note?: string }> = {
  unconfigured: { at: 0, mark: "warning", note: "待配置流程" },
  insufficient: { at: 0, mark: "warning", note: "材料不足" },
  available: { at: 1, mark: "current", note: "待领取" },
  assigned: { at: 2, mark: "current", note: "待审核" },
  executing: { at: 3, mark: "current", note: "执行中" },
  unknown: { at: 3, mark: "warning", note: "结果待核实" },
  failed: { at: 3, mark: "danger", note: "执行失败" },
  completed: { at: 4, mark: "done" },
};

const markClass: Record<Mark, string> = {
  done: "border-primary bg-primary text-primary-foreground",
  current: "border-primary text-primary",
  warning: "border-warning text-warning",
  danger: "border-destructive text-destructive",
  todo: "border-border text-muted-foreground",
};

/** Stage view of a work order; superseded and unrecognised states fall back to the progress badge. */
export function WorkOrderProgress({ state }: { state: string }) {
  const position = positions[state];
  if (!position) return null;
  return <ol aria-label="工单进度" className="mt-3 grid grid-cols-5 gap-1 text-xs">
    {steps.map((step, index) => {
      const mark: Mark = index < position.at ? "done" : index === position.at ? position.mark : "todo";
      const label = step + (index === position.at && position.note ? "：" + position.note : mark === "done" ? "：已完成" : index > position.at ? "：未开始" : "");
      return <li key={step} aria-current={index === position.at ? "step" : undefined} aria-label={label} className="grid min-w-0 justify-items-center gap-1 text-center">
        <span className="flex w-full items-center">
          <span aria-hidden="true" className={cn("h-px flex-1", index === 0 ? "invisible" : index <= position.at ? "bg-primary" : "bg-border")} />
          <span aria-hidden="true" className={cn("grid size-6 shrink-0 place-items-center rounded-full border-2 text-[0.7rem] font-semibold", markClass[mark])}>
            {mark === "done" ? "✓" : mark === "danger" ? "!" : mark === "warning" ? "?" : index + 1}
          </span>
          <span aria-hidden="true" className={cn("h-px flex-1", index === steps.length - 1 ? "invisible" : index < position.at ? "bg-primary" : "bg-border")} />
        </span>
        <span className={cn("max-w-full truncate", index === position.at ? "font-medium text-foreground" : "text-muted-foreground")}>{step}</span>
        {index === position.at && position.note && <span className={cn("max-w-full truncate", position.mark === "danger" ? "text-destructive" : position.mark === "warning" ? "text-warning" : "text-muted-foreground")}>{position.note}</span>}
      </li>;
    })}
  </ol>;
}
