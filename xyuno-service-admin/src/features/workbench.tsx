import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
export function Workbench({
  queues,
  unavailable,
  root,
  periodSearch,
}: {
  queues: {
    id: string;
    title: string;
    count: number | undefined;
    key: string;
  }[];
  unavailable: (key: string) => ReactNode;
  root: boolean;
  periodSearch: Record<string, string | undefined>;
}) {
  const links = [
    ["applications", "应用配置", "提示词、音色与配置版本"],
    ["devices", "设备接入", "签发 SK 与调整绑定"],
    ["voices", "音色管理", "注册、试听与删除"],
    ["sync", "任务追踪", "按任务编号查询进度"],
    ...(root ? [["dashboard", "资源分析", "查看趋势和设备分布"]] : []),
    ["dealers", "账号权益", "有效期与并发额度"],
  ];
  return (
    <>
      <section className="board-panel">
        <header>
          <h2>待处理</h2>
        </header>
        <div className="work-links">
          {queues.map((queue) => (
            <Link
              className="work-queue"
              key={queue.id}
              to="/$module"
              params={{ module: queue.id }}
              search={
                queue.id === "audit"
                  ? { ...periodSearch, status: "uncertain" }
                  : { queue: "attention" }
              }
            >
              <i aria-hidden />
              <span>{queue.title}</span>
              <strong>{queue.count ?? "—"}</strong>
              <small>
                {queue.count === undefined
                  ? unavailable(queue.key)
                  : "查看明细 →"}
              </small>
            </Link>
          ))}
        </div>
      </section>
      <section className="board-panel">
        <header>
          <h2>常用操作</h2>
        </header>
        <div className="work-links">
          {links.map(([id, name, note]) => (
            <Link key={id} to="/$module" params={{ module: id }}>
              <strong>{name} ↗</strong>
              <small>{note}</small>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
