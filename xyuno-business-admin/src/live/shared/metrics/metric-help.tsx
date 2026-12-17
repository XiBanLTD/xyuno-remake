import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { metricDescriptions } from "./metric-descriptions";

export function MetricHelp({label, description = metricDescriptions[label], marker = "?"}: {label: string; description?: ReactNode; marker?: "?" | "!"}) {
  const [mode, setMode] = useState<"closed" | "preview" | "pinned">("closed");
  const id = useId();
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelLeave = () => clearTimeout(leaveTimer.current);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  if (!description) return null;
  function preview() {
    cancelLeave();
    setMode(previous => previous === "pinned" ? previous : "preview");
  }
  function leave() {
    cancelLeave();
    leaveTimer.current = setTimeout(() => setMode(previous => previous === "preview" ? "closed" : previous), 150);
  }
  return <Popover open={mode !== "closed"} onOpenChange={open => { if (!open) setMode("closed"); }}>
    <PopoverAnchor asChild>
      <button type="button" aria-label={label + "的指标说明"} aria-expanded={mode !== "closed"}
        aria-controls={mode === "closed" ? undefined : id} aria-describedby={mode === "closed" ? undefined : id}
        className={"ms-1 inline-flex size-6 shrink-0 items-center justify-center align-middle text-muted-foreground hover:text-foreground focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-primary after:grid after:size-4 after:place-content-center after:rounded-full after:border after:text-[11px] after:font-semibold after:leading-none " + (marker === "!" ? "cursor-pointer after:content-['!']" : "cursor-help after:content-['?']")}
        onPointerEnter={event => { if (event.pointerType === "mouse") preview(); }}
        onPointerLeave={leave} onFocus={preview} onBlur={() => setMode("closed")}
        onClick={() => { cancelLeave(); setMode(previous => previous === "pinned" ? "closed" : "pinned"); }}
      />
    </PopoverAnchor>
    <PopoverContent id={id} role="tooltip" side="top" collisionPadding={12} className="max-w-[calc(100vw-2rem)] p-3 text-sm leading-relaxed"
      onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
      onPointerEnter={cancelLeave} onPointerLeave={leave}
      onInteractOutside={event => {
        // The trigger handles its own toggle when the preview is already open.
        if (event.target instanceof Element && event.target.closest("button")?.getAttribute("aria-controls") === id) event.preventDefault();
      }}>
      <strong className="mb-1 block">{label}</strong>{description}
    </PopoverContent>
  </Popover>;
}

export function MetricLabel({label, description}: {label: string; description?: string}) {
  return <>{label}<MetricHelp label={label} description={description} /></>;
}
