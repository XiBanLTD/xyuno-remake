export function uncertainRequestMessage(reason: string, uncertain: boolean) {
  return uncertain ? reason + " 操作结果待核实，请先查询原记录。" : reason;
}

// Each caller selects one surface: its inline error state or a notification.
export function reportRequestError(error: unknown, display: (message: string) => void) {
  display(error instanceof Error ? error.message : "请求失败，请检查服务状态。");
}
