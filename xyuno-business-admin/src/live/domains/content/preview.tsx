import { useEffect, useMemo, useState } from "react";
import {
  renderPresentation,
  type RolePresentation,
  type PresentationVariables,
} from "@xinyuzhou/contracts/role-presentation";
import { adminRequest, ApiError, object, rows, str, type Row } from "../../infra/api";
import { useAdmin } from "../../auth/session";
import { useTheme } from "@/context/theme-provider";
import { label } from "../../shared/display";
import { Button } from "@/components/ui/button";
import { GuardedDialog } from "@/components/shared/dialog";
export function WorkPreview({ row, module }: { row: Row; module: string }) {
  const { resolvedTheme } = useTheme();
  const { token, target } = useAdmin();
  const [opened, setOpened] = useState(false);
  const [assets, setAssets] = useState(object(row.review_assets)),
    [error, setError] = useState("");
  const snapshot = object(row.snapshot),
    content = object(snapshot.content);
  useEffect(() => { setAssets(object(row.review_assets)); setError(""); setOpened(false); }, [row]);
  useEffect(() => {
    let active = true;
    const timer = setInterval(() => {
      const expiring = Object.values(assets).some(
        (v) => Number(object(v).expires_at) * 1000 < Date.now() + 30000,
      );
      if (expiring)
        void adminRequest(
          token,
          `product/${module}/${encodeURIComponent(str(row.id))}`,
          "GET", undefined, undefined, target,
        )
          .then((r) => {
            if (active) setAssets(object(r.review_assets));
          })
          .catch(() => {
            if (active) setError("授权图片已过期，请刷新详情。");
          });
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [row, token, module, assets, target]);
  const urls = Object.fromEntries(
    Object.entries(assets).map(([id, v]) => [id, str(object(v).url)]),
  );
  const rendered = useMemo(
    () =>
      renderPresentation({
        theme: resolvedTheme,
        presentation: content.presentation as RolePresentation | undefined,
        variables: content.variables as unknown as
          | PresentationVariables
          | undefined,
        character: str(snapshot.name),
        text: str(content.opening),
        opening: true,
        showcase: true,
        before: true,
        after: true,
        styles: true,
        assetUrls: urls,
        assets: {
          cover: urls[str(content.imageId)],
          avatar:
            urls[str(object(object(content.artwork).avatar).imageId)] ||
            urls[str(content.imageId)],
        },
        unavailableLabel: "图片暂不可用",
        externalResources: false,
        nonce: crypto.randomUUID().replaceAll("-", ""),
        channel: "admin-preview",
        workId: str(row.id),
      }),
    [content, row.id, JSON.stringify(urls), snapshot.name, resolvedTheme],
  );
  const cover = str(content.cover) || urls[str(content.imageId)];
  const publicationId =
    row.publication_id || (module === "publications" ? row.id : null);
  const clientAddress = (target.version === "v0"
    ? import.meta.env.VITE_CLIENT_APP_V0_URL
    : import.meta.env.VITE_CLIENT_APP_V1_URL ?? import.meta.env.VITE_CLIENT_APP_URL)?.trim() || "";
  const [publicationRead, setPublication] = useState<{ id: string; targetId: string; value: Row } | null>(null);
  const [publicationError, setPublicationError] = useState("");
  useEffect(() => {
    let active = true;
    setPublication(null);
    setPublicationError("");
    const id = str(publicationId);
    const receive = (value: Row) => { if (active) setPublication({ id, targetId: target.id, value }); };
    if (module === "publications") receive(row);
    else if (publicationId && clientAddress) {
      void adminRequest(token, `product/publications/${encodeURIComponent(str(publicationId))}`, "GET", undefined, undefined, target)
        .then(receive)
        .catch(error => {
          if (active) setPublicationError(error instanceof ApiError && error.status === 404
            ? "此作品当前不提供公开访问，请以送审快照审核。"
            : "暂时无法确认用户端作品的公开状态，请以送审快照审核。");
        });
    }
    return () => { active = false; };
  }, [publicationId, clientAddress, module, row, token, target]);
  const publication = publicationRead?.id === str(publicationId) && publicationRead.targetId === target.id
    ? publicationRead.value : null;
  const publiclyAvailable = publication?.moderation_status === "approved" &&
    ["public", "unlisted"].includes(str(publication.visibility));
  const clientUrl = new URL(
    clientAddress || "/webapp2/",
    window.location.origin,
  );
  clientUrl.hash =
    (snapshot.kind === "story" || row.kind === "story"
      ? "novelDetail"
      : "cardDetail") +
    "?id=" +
    encodeURIComponent(str(publicationId)) +
    "&tab=public";
  const title = str(snapshot.name) || "作品快照";
  const tags = [...(Array.isArray(content.tags) ? content.tags : []),
    ...(Array.isArray(content.categories) ? content.categories : [])].map(str).filter(Boolean);
  const settings = ["identity", "personality", "scenario", "before", "after", "prompt", "plotRules", "replyStyle", "authorNote"]
    .filter(key => typeof content[key] === "string" && str(content[key]).trim());
  const summary = <div className="flex min-w-0 flex-col gap-4 sm:flex-row">
    {cover && <img src={cover} alt="作品封面" referrerPolicy="no-referrer" className="max-h-60 w-full rounded-lg object-contain sm:w-36 sm:self-start" />}
    <div className="grid min-w-0 content-start gap-3">
      <h3 className="break-words text-xl font-semibold">{title}</h3>
      {str(content.subtitle).trim() && <p className="text-sm text-muted-foreground">{str(content.subtitle)}</p>}
      {str(content.introduction).trim() && <p className="whitespace-pre-wrap break-words text-sm leading-7">{str(content.introduction)}</p>}
      {tags.length > 0 && <div className="flex flex-wrap gap-2">{tags.map((tag, i) => <span key={i} className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">{tag}</span>)}</div>}
    </div>
  </div>;
  const card = (expanded = false) => <div className="grid min-w-0 gap-3">
    <h3 className="text-sm font-medium">展示卡与开场白</h3>
    <iframe title={expanded ? "用户视角送审预览" : "送审卡面预览"}
      className={expanded ? "h-[55dvh] min-h-80 w-full rounded-lg border bg-background" : "h-[480px] w-full rounded-lg border bg-background"}
      sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={rendered.document} />
    {!rendered.valid && <p role="status" className="text-xs text-muted-foreground">部分展示内容未通过安全校验，已使用安全呈现。可展开安全校验说明查看详情。</p>}
  </div>;
  const chapters = rows(content.chapters);
  const chapterList = chapters.length > 0 && <section className="grid gap-2" aria-label="作品章节">
    <h3 className="text-sm font-medium">章节（{chapters.length}）</h3>
    {chapters.map((chapter, i) => <details key={str(chapter.id) || i} className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{i + 1} · {str(chapter.title) || "未命名章节"}</summary>
      <p className="mt-3 whitespace-pre-wrap break-words leading-7">{str(chapter.text)}</p>
    </details>)}
  </section>;
  return <div className="grid min-w-0 gap-4">
    <section className="grid min-w-0 gap-5 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-xs text-muted-foreground">本轮送审版本 · 只读预览</p>
        <Button size="sm" variant="outline" onClick={() => setOpened(true)}>打开送审作品</Button>
      </div>
      {summary}{card()}{chapterList}
    </section>
    {settings.length > 0 && <details className="rounded-xl border bg-card p-4">
      <summary className="cursor-pointer text-sm font-medium">角色设定与创作说明（{settings.length}）</summary>
      <div className="mt-4 grid gap-5">{settings.map(key => <section key={key} className="grid gap-2">
        <h3 className="text-sm font-medium">{key === "identity" ? "角色设定" : label(key)}</h3>
        <p className="whitespace-pre-wrap break-words text-sm leading-7">{str(content[key])}</p>
      </section>)}</div>
    </details>}
    {rows(content.cast).length > 0 && <details className="rounded-xl border bg-card p-4">
      <summary className="cursor-pointer text-sm font-medium">角色阵容（{rows(content.cast).length}）</summary>
      <div className="mt-4 grid gap-4">{rows(content.cast).map((cast, i) => {
        const detail = object(cast.content), image = str(detail.cover) || urls[str(detail.imageId)];
        return <article key={str(cast.id) || i} className="grid gap-2 text-sm">
          <h3 className="font-medium">{str(cast.name)}</h3>
          {image && <img className="max-h-48 rounded-lg object-contain" referrerPolicy="no-referrer" alt={str(cast.name)} src={image} />}
          {["subtitle", "introduction", "identity", "personality", "scenario", "opening"].filter(key => str(detail[key]).trim()).map(key =>
            <p key={key} className="whitespace-pre-wrap break-words leading-7"><span className="text-muted-foreground">{label(key)}：</span>{str(detail[key])}</p>)}
        </article>;
      })}</div>
    </details>}
    {rendered.diagnostics.length > 0 && <details className="rounded-xl border bg-card p-4">
      <summary className="cursor-pointer text-sm font-medium">展示安全校验说明（{rendered.diagnostics.length}）</summary>
      <ul className="mt-3 grid gap-2 text-sm text-muted-foreground">{rendered.diagnostics.map((diagnostic, i) => <li key={i}>{diagnostic.message}</li>)}</ul>
    </details>}
    {publicationId && <details className="rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-medium">公开版本参考</summary>
      <div className="mt-3 grid gap-2 text-muted-foreground">
        <p>公开版可能与本轮送审内容不同，审核请以此处送审快照为准。</p>
        {!clientAddress && <p>用户端入口尚未配置，可在此查看送审快照。</p>}
        {clientAddress && publication && !publiclyAvailable && <p>此作品尚未公开，请以送审快照审核。</p>}
        {publicationError && <p>{publicationError}</p>}
        {publiclyAvailable && clientAddress && ["http:", "https:"].includes(clientUrl.protocol) &&
          <a className="justify-self-start text-primary underline" href={clientUrl.href} target="_blank" rel="noopener noreferrer">打开已公开版本</a>}
      </div>
    </details>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {opened && <GuardedDialog title={title} description="本轮送审快照 · 用户视角只读预览" wide scrollBody onClose={() => setOpened(false)} initialFocus="title">
      <div className="grid min-w-0 gap-5">{summary}{card(true)}{chapterList}</div>
    </GuardedDialog>}
  </div>;
}
