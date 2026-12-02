import type { Row } from "../../../live/infra/api";
import { sortReport } from "../../../live/shared/lists/report-sort";

const numbers = ["prompt_tokens","completion_tokens","reserved","charged","released","amount","held_change","heat","likes","collections","conversation_turns","multiplier",
  "input_tokens","output_tokens","total_tokens","total_bytes","asset_bytes","message_count","work_count","request_count","coverage_pct","tokens_per_request"];
export function demoSort<T extends Row>(items:T[],raw:string|null) {
  if (!raw) return items;
  const [columnId,direction] = raw.split(":");
  return direction === "asc" || direction === "desc" ? sortReport(items,{columnId,direction},numbers) : items;
}
