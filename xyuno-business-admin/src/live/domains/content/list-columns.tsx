import { type DataColumn } from "@xinyuzhou/admin-ui";
import { object,type Row } from "../../infra/api";
import { formatBytes } from "../../shared/metrics/content-size";
import { metricDescriptions } from "../../shared/metrics/metric-descriptions";
import { MetricHelp } from "../../shared/metrics/metric-help";

export function contentSizeColumns(legacy: boolean): DataColumn<Row>[] {
  const columns: DataColumn<Row>[] = [];
      for (const [id, name] of [
        ["total_known_bytes", "总大小"], ["structured_bytes", "正文大小"], ["referenced_asset_bytes", "附件大小"],
      ] as const) {
        columns.push({
          id, label: name, sortable:!legacy,
          header: name, headerAccessory: id === "total_known_bytes" ? <MetricHelp label={name} description={metricDescriptions["内容大小"]} /> : undefined,
          align: "end",
          cell: row => {
            const size = object(row.size_summary);
            if (size.total_known_bytes == null) return "待统计";
            const partial = size.completeness === "partial" && id !== "structured_bytes";
            return <span title={String(size[id]) + " 字节"}>
              {partial && "≥ "}{formatBytes(size[id])}
              {id === "referenced_asset_bytes" && <span className="block text-xs text-muted-foreground">
                {String(size.distinct_asset_count)} 个附件{partial && ` · ${size.unknown_asset_count} 个大小未知`}
              </span>}
            </span>;
          },
        });
      }
  return columns;
}
