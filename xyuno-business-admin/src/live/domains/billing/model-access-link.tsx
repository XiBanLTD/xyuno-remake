import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GuardedDialog } from "@/components/shared/dialog";

const sessionKey = "xyuno:service-admin-origin";
function modelsUrl(address: string, model: string) {
  const target = new URL(address);
  if (!["https:", "http:"].includes(target.protocol) || target.username || target.password ||
      target.origin === window.location.origin) {
    throw new Error("请输入独立服务管理端的 HTTP 或 HTTPS 地址。");
  }
  const url = new URL("/models", target.origin);
  url.searchParams.set("q", model);
  return url;
}

export function ModelAccessLink({model}: {model: string}) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [initial, setInitial] = useState("");
  const [error, setError] = useState("");
  function show() {
    const origin = import.meta.env.VITE_SERVICE_ADMIN_URL || window.sessionStorage.getItem(sessionKey) || "";
    if (origin) {
      try {
        const target = modelsUrl(origin, model);
        window.open(target.href, "_blank", "noopener,noreferrer");
        return;
      } catch {
        // Allow correction of a stale or invalid management address.
      }
    }
    setAddress(origin);
    setInitial(origin);
    setError("");
    setOpen(true);
  }
  function visit() {
    let target: URL;
    try {
      target = modelsUrl(address.trim(), model);
    } catch {
      setError("请输入独立服务管理端的 HTTP 或 HTTPS 地址。");
      return;
    }
    window.open(target.href, "_blank", "noopener,noreferrer");
    window.sessionStorage.setItem(sessionKey, target.origin);
    setOpen(false);
  }
  return <>
    <Button size="sm" variant="outline" onClick={show}>编辑 / 下线接入</Button>
    {open && <GuardedDialog title="管理模型接入" description={model} onClose={() => setOpen(false)}
      dirty={address.trim() !== initial.trim()}
      footer={<Button type="submit" form="model-access-destination">打开模型目录</Button>}>
      <p className="text-sm">使用服务管理端的超级管理员账号打开模型目录，可编辑接入或下线模型。下线后不再受理新调用，已受理的请求和历史账单保留。</p>
      <form id="model-access-destination" onSubmit={event => { event.preventDefault(); visit(); }}>
        <label className="admin-form-field"><span className="font-medium">服务管理端地址</span><span className="admin-form-control grid gap-1.5"><Input required type="url" placeholder="https://…" value={address}
            onChange={event => {setAddress(event.target.value); setError("");}} />
        </span></label>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      </form>
    </GuardedDialog>}
  </>;
}
