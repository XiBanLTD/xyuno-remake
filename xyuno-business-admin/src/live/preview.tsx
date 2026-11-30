import { useEffect, useMemo, useState } from "react";
import {
  renderPresentation,
  type RolePresentation,
  type PresentationVariables,
} from "@xinyuzhou/contracts/role-presentation";
import { adminRequest, ApiError, object, rows, str, type Row } from "./api";
import { useAdmin } from "./session";
import { useTheme } from "@/context/theme-provider";
import { DataView, label, Panel } from "./components";
export function WorkPreview({ row, module }: { row: Row; module: string }) {
  const { resolvedTheme } = useTheme();
  const { token, target } = useAdmin();
  const [assets, setAssets] = useState(object(row.review_assets)),
    [error, setError] = useState("");
  const snapshot = object(row.snapshot),
    content = object(snapshot.content);
  useEffect(() => setAssets(object(row.review_assets)), [row]);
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
  }, [row, token, module, assets]);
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
  return (
    <div className="grid gap-5">
      {publicationId && !clientAddress && (
        <p className="text-sm text-muted-foreground">
          用户端入口尚未配置，可在此查看送审快照。
        </p>
      )}
      {publicationId && clientAddress && publication && !publiclyAvailable && (
        <p className="text-sm text-muted-foreground">此作品尚未公开，请以送审快照审核。</p>
      )}
      {publicationError && <p className="text-sm text-muted-foreground">{publicationError}</p>}
      {publicationId &&
        publiclyAvailable &&
        clientAddress &&
        ["http:", "https:"].includes(clientUrl.protocol) && (
          <a
            className="text-primary underline"
            href={clientUrl.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开用户端作品
          </a>
        )}
      <Panel title={str(snapshot.name) || "作品快照"}>
        {cover && (
          <img
            src={cover}
            alt="作品封面"
            className="mb-4 max-h-72 rounded object-contain"
          />
        )}
        <p>{str(content.subtitle)}</p>
        <p className="whitespace-pre-wrap">{str(content.introduction)}</p>
        <p className="mt-2 text-sm">
          {[
            ...(Array.isArray(content.tags) ? content.tags : []),
            ...(Array.isArray(content.categories) ? content.categories : []),
          ]
            .map(str)
            .join(" · ")}
        </p>
      </Panel>
      <Panel title="展示卡与开场白">
        <iframe
          title="送审卡面预览"
          className="h-[360px] w-full rounded border"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={rendered.document}
        />
        {!rendered.valid && <DataView data={rendered.diagnostics} />}
      </Panel>
      {[
        "identity",
        "personality",
        "scenario",
        "before",
        "after",
        "prompt",
        "plotRules",
        "replyStyle",
        "authorNote",
      ]
        .filter((k) => content[k])
        .map((k) => (
          <Panel key={k} title={label(k)}>
            <p className="whitespace-pre-wrap">{str(content[k])}</p>
          </Panel>
        ))}
      {rows(content.cast).length > 0 && (
        <Panel title="角色阵容">
          {rows(content.cast).map((cast, i) => (
            <article className="mb-4" key={i}>
              <h3 className="font-semibold">{str(cast.name)}</h3>
              {(str(object(cast.content).cover) ||
                urls[str(object(cast.content).imageId)]) && (
                <img
                  className="my-2 max-h-48 rounded object-contain"
                  alt={str(cast.name)}
                  src={
                    str(object(cast.content).cover) ||
                    urls[str(object(cast.content).imageId)]
                  }
                />
              )}
              <DataView data={object(cast.content)} />
            </article>
          ))}
        </Panel>
      )}
      {rows(content.chapters).map((chapter, i) => (
        <details key={str(chapter.id) || i}>
          <summary>
            {i + 1} · {str(chapter.title)}
          </summary>
          <p className="whitespace-pre-wrap">{str(chapter.text)}</p>
        </details>
      ))}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>完整送审快照与元数据</summary>
        <DataView data={row} />
      </details>
    </div>
  );
}
