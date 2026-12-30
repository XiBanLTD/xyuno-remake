import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GuardedDialog } from "@/components/shared/dialog";
import { useAdmin } from "../../auth/session";
import { adminRequest, ApiError, apiPath, object, rows, str, type Row } from "../../infra/api";
import type { PromptClient } from "./api";
import { cardTestBody, testFileProblem, TEST_FILE_LIMIT, type TestCard } from "./test-forms";
const base = "product/prompt-tests";
/** 回复读取的间隔；任务由 Client 的测试账号执行，读取只是看它走到哪一步。 */
const POLL_MS = 1500;
const toBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(new Error("无法读取所选文件。"));
  reader.readAsDataURL(file);
});
/**
 * 对一个已发布版本做一次测试：上传测试角色卡（JSON、PNG、XML）、写一句本轮输入，由服务端的测试账号以聊天模型执行一次。
 * 回复经过与玩家回复相同的三次内容安全检查，只有通过的回复才会显示；测试不进任何玩家账。
 * 发送与解析都带固定的请求编号：结果未知时沿用原编号重试，服务端同编号只登记一次。
 */
export function PromptTestDialog({ client, id, name, version, onClose }: { client: PromptClient; id: string; name: string; version: number; onClose: () => void }) {
  const { token } = useAdmin();
  const [file, setFile] = useState<File | null>(null), [pickerKey, setPickerKey] = useState(0);
  const [card, setCard] = useState<TestCard>(), [input, setInput] = useState("");
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [uncertain, setUncertain] = useState(false);
  const [task, setTask] = useState(""), [result, setResult] = useState<Row>();
  const parseKey = useRef(""), sendKey = useRef(""), lock = useRef(false), alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  function resetCard() { setFile(null); setCard(undefined); setPickerKey(key => key + 1); parseKey.current = ""; setError(""); setUncertain(false); sendKey.current = ""; setTask(""); setResult(undefined); }
  async function parse(chosen: File) {
    const problem = testFileProblem(chosen);
    if (problem) { setError(problem); return; }
    if (lock.current) return;
    lock.current = true; setBusy("正在解析角色卡…"); setError(""); setCard(undefined); setResult(undefined); setTask(""); sendKey.current = "";
    parseKey.current = crypto.randomUUID();
    try {
      const response = await adminRequest(token, base, "POST", { action: "prepare", name: chosen.name, data: await toBase64(chosen) }, parseKey.current);
      setCard({ name: str(response.name), content: object(response.content), report: object(response.report) });
    } catch (failure) { setError((failure as Error).message); }
    finally { lock.current = false; setBusy(""); }
  }
  async function watch(taskId: string) {
    while (alive.current) {
      const view = await adminRequest(token, apiPath(base, { task: taskId }));
      if (!alive.current) return;
      if (view.finished === true) { setResult(view); return; }
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  }
  async function send() {
    if (!card || !input.trim() || lock.current) return;
    lock.current = true; setBusy("正在登记测试…"); setError(""); setResult(undefined);
    sendKey.current ||= crypto.randomUUID();
    let queued = task;
    try {
      if (!queued) {
        // 模板文本取该版本的模板渲染结果，与绑定用途时使用的文本一致。
        const rendered = await client.request<{ text: string; issues: { severity: string; message: string }[] }>(`/prompts/${encodeURIComponent(id)}/versions/${version}/render`, { format: "markdown", mode: "template" });
        const blocking = rendered.issues.filter(issue => issue.severity === "error");
        if (blocking.length) throw new Error("此版本的模板无法渲染：" + blocking.map(issue => issue.message).join("；"));
        const response = await adminRequest(token, base, "POST", cardTestBody({ id, version, template: rendered.text, card, input }), sendKey.current);
        queued = str(response.task_id) || str(response.id);
        setTask(queued); setUncertain(false);
      }
      setBusy("等待模型回复…");
      await watch(queued);
    } catch (failure) {
      // 登记结果未知（超时、断网）时保留原请求编号，重试不会再登记一个新测试。
      const unknown = !queued && failure instanceof ApiError && failure.uncertain;
      setUncertain(unknown); setError((failure as Error).message);
      if (!unknown && !queued) sendKey.current = "";
    } finally { lock.current = false; setBusy(""); }
  }
  const failure = result && str(result.status) !== "completed" ? object(result.error) : undefined;
  const dirty = (!!file || !!input.trim()) && !result;
  const blocked = card && object(card.report.validation).valid === false ? str(object(card.report.validation).message) : "";
  const warnings = rows(card?.report.warnings), dropped = rows(card?.report.dropped);
  return <GuardedDialog wide scrollBody initialFocus="title" title={`测试「${name}」v${version}`} dirty={dirty} busy={!!busy && !task || uncertain} onClose={onClose}
    description="用这个已发布版本的模板和一张测试角色卡向聊天模型发一次请求，回复经内容安全检查后显示。不扣任何玩家电量。"
    footer={<Button disabled={!card || !input.trim() || !!busy || !!blocked} onClick={() => void send()}>{busy || (uncertain ? "重试登记" : task && !result ? "继续查看回复" : result ? "再测一次" : "发送测试")}</Button>}>
    <form className="admin-form grid gap-3 rounded-lg border bg-muted/20 p-3 [--admin-form-label-width:7rem]" onSubmit={event => { event.preventDefault(); void send(); }}>
      <div className="admin-form-field"><label htmlFor="prompt-test-file">测试角色卡</label>
        <div className="grid min-w-0 gap-2">
          <div className="flex min-w-0 flex-wrap items-start gap-2">
            <Input className="flex-1" key={pickerKey} id="prompt-test-file" type="file" accept=".json,.png,.xml,application/json,image/png,text/xml,application/xml" aria-describedby="prompt-test-file-help" disabled={!!busy || uncertain}
              onChange={event => { const chosen = event.target.files?.[0] ?? null; setFile(chosen); if (chosen) void parse(chosen); }} />
            {file && <Button type="button" variant="ghost" size="sm" disabled={!!busy || uncertain} onClick={resetCard}>清除文件</Button>}
          </div>
          <p id="prompt-test-file-help" className="text-xs leading-5 text-muted-foreground">JSON、PNG 或 XML 角色卡，最大 {TEST_FILE_LIMIT / 1024 / 1024} MB。只读取文字字段，不会保存为作品。</p>
        </div>
      </div>
      {card && <div className="admin-form-field"><span>解析结果</span>
        <div className="grid gap-1 text-sm" role="status">
          <p>角色：{card.name}</p>
          {warnings.length > 0 && <p className="text-muted-foreground">提示 {warnings.length} 项：{warnings.slice(0, 3).map(item => str(item.detail)).join("；")}{warnings.length > 3 ? "…" : ""}</p>}
          {dropped.length > 0 && <p className="text-muted-foreground">未导入 {dropped.length} 项（展示用样式、外链图片等）。</p>}
          {blocked && <p role="alert" className="text-destructive">此角色卡不符合创作规则，不能用于测试：{blocked}</p>}
        </div></div>}
      <div className="admin-form-field"><label htmlFor="prompt-test-input">本轮输入</label>
        <Textarea id="prompt-test-input" rows={3} maxLength={10000} value={input} disabled={!!busy || uncertain} placeholder="填写要对角色说的一句话" onChange={event => { setInput(event.target.value); setResult(undefined); setTask(""); sendKey.current = ""; }} /></div>
    </form>
    {busy && <p role="status" className="text-sm text-muted-foreground">{busy}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {uncertain && <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">登记结果尚未确认。重试沿用同一请求编号，服务端不会重复登记。<span className="mt-1 block break-all font-mono text-xs">请求编号：{sendKey.current}</span></p>}
    {result && !failure && <section aria-label="模型回复" className="grid gap-2"><h3 className="text-sm font-medium">模型回复 · {str(result.model)}</h3>
      <pre tabIndex={0} className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-sm">{str(result.text)}</pre></section>}
    {failure && <section aria-label="测试失败" className="grid gap-1 rounded-md border border-destructive/40 p-3 text-sm"><p role="alert" className="text-destructive">{str(failure.message) || "测试没有完成。"}</p>{str(failure.code) && <p className="text-xs text-muted-foreground">错误码：{str(failure.code)}</p>}</section>}
  </GuardedDialog>;
}
