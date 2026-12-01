import { useState } from "react";
import { Button } from "@/components/ui/button";
import { adminRequest, object, str, type Row } from "../../infra/api";
import { Panel } from "../../shared/panel";
import { useAdmin } from "../../auth/session";
import { date } from "../workflows/shared";

export function TicketMessages({ ticketId, messages, caption = "工单对话" }: { ticketId: string; messages: Row[]; caption?: string }) {
  const { token } = useAdmin();
  const [urls, setUrls] = useState<Record<string, string>>({}),
    [error, setError] = useState("");
  async function attachment(id: string) {
    try {
      const r = await adminRequest(
        token,
        `product/tickets/${encodeURIComponent(ticketId)}/assets/${encodeURIComponent(id)}`,
      );
      setUrls((old) => ({ ...old, [id]: str(r.url) }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Panel title={caption}>
      {messages.map((message) => (
        <article className="grid min-w-0 gap-0.5 border-t py-2 first:border-t-0 first:pt-0 last:pb-0" key={str(message.id)}>
          <p className="text-xs text-muted-foreground">
            {message.author_role === "user" ? "用户" : "客服"} ·{" "}
            {date(message.created_at)}
          </p>
          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{str(message.text)}</p>
          {(Array.isArray(message.attachments) ? message.attachments : []).map(
            (asset) => {
              const id =
                typeof asset === "string" ? asset : str(object(asset).id);
              return (
                <div key={id}>
                  <Button variant="link" onClick={() => void attachment(id)}>
                    查看附件
                  </Button>
                  {urls[id] && (
                    <a href={urls[id]} target="_blank" rel="noreferrer">
                      <img
                        src={urls[id]}
                        alt="工单附件"
                        className="max-h-72"
                        onError={() => setUrls((old) => ({ ...old, [id]: "" }))}
                      />
                    </a>
                  )}
                </div>
              );
            },
          )}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
    </Panel>
  );
}
