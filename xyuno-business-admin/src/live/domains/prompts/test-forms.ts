import type { Row } from "../../infra/api";
/** 测试角色卡的文件上限，与服务端解析接口一致（10 MiB）。 */
export const TEST_FILE_LIMIT = 10 * 1024 * 1024;
export interface TestCard { name: string; content: Row; report: Row }
export function testFileProblem(file: File): string {
  if (!/\.(json|png|xml)$/i.test(file.name)) return "请选择 JSON、PNG 或 XML 角色卡。";
  if (file.size > TEST_FILE_LIMIT) return `请选择不超过 ${TEST_FILE_LIMIT / 1024 / 1024} MB 的文件。`;
  if (file.size === 0) return "所选文件是空的。";
  return "";
}
/** 开场白（如果有）作为对话记录的第一句，与玩家开始会话时一致。 */
export function cardTestBody({ id, version, template, card, input }: { id: string; version: number; template: string; card: TestCard; input: string }) {
  const opening = typeof card.content.opening === "string" ? card.content.opening.trim() : "";
  return {
    action: "send", prompt_id: id, version, template, name: card.name, content: card.content,
    ...(opening ? { history: [{ role: "assistant", content: opening }] } : {}), text: input.trim(),
  };
}
