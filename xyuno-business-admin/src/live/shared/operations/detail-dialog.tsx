import { Button } from "@/components/ui/button";
import { DeferredLoading } from "@xinyuzhou/admin-ui";
import { LegacyWriteActions } from "../../compat/v0/legacy-write-actions";
import { CustomerAccountDetails } from "../../domains/accounts/customer-account";
import { ContentPreview,LinkedWorkOrder } from "../../domains/content/controller";
import { InviteDetails } from "../../domains/invitations/details";
import { TicketDetails } from "../../domains/support/controller";
import { DataView } from "../data-view";
import { title } from "../display";
import { metricDescriptions } from "../metrics/metric-descriptions";
import { Panel } from "../panel";
import type { OperationsState } from "./controller";
import { OperationsDetail } from "./record-detail";
import { CopyLinkButton } from "../detail-header";

export function OperationDetailDialog({ state }: { state: OperationsState }) {
  const { module, query, profile, legacy, rowActions, refresh, conversationState, setConversationState, ticketCommand, ensureTicket, detail, setDetail, isInviteList, DetailContainer, data, items, busy, error, stats, move, closeDetail, act, moreDetail, actions } = state;
  const inviteActions = isInviteList && detail ? actions(module, detail) : [];
  function inviteButton(shortLabel: string, suffix: string, variant: "ghost" | "outline" | "default", className?: string) {
    const action = inviteActions.find(item => item.label === shortLabel + suffix);
    return detail && action && <Button variant={variant} className={className} disabled={!action.enabled}
      onClick={() => act(action.label, detail)}>{shortLabel}<span className="sr-only">{suffix}</span></Button>;
  }
  return <>
      {(detail || query.record) && (
        <DetailContainer
          busy={ticketCommand.locked || (module === "tickets" && conversationState.busy)}
          dirty={module === "tickets" && conversationState.dirty}
          wide={!isInviteList}
          title={isInviteList ? "邀请码详情" : module === "accounts" ? "客户账号详情" : detail ? title(detail) : "读取详情"}
          onClose={closeDetail}
          footerStart={inviteButton("删除", "邀请码", "ghost", "text-destructive hover:text-destructive min-[480px]:me-auto")}
          footer={isInviteList ? detail && (
            <div className="col-span-full grid grid-cols-3 gap-2 min-[480px]:flex">
              {inviteButton("暂停", "邀请码", "outline")}
              {inviteButton("恢复", "邀请码", "outline")}
              {inviteButton("编辑", "内容", "default")}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {detail && query.record && <CopyLinkButton />}
              {detail && legacy && <LegacyWriteActions module={module} row={detail} profile={profile} onSaved={() => { closeDetail(); refresh(value => value + 1); }} />}
              {legacy && module === "reviews" && detail?.status === "pending" && (!detail.work_order_id || detail.can_open_work_order === false) && (
                <p className="text-sm text-muted-foreground">当前快照仅供查看，请从审核工单处理作品。</p>
              )}
              {detail && <LinkedWorkOrder module={module} row={detail} ensureTicket={ensureTicket} locked={ticketCommand.locked || conversationState.busy || conversationState.dirty} />}
              {detail && ["reviews", "publications"].includes(module) && (
                <>
                  <Button
                    variant="outline"
                    disabled={items.findIndex((r) => r.id === detail.id) <= 0}
                    onClick={() => move(-1)}
                  >
                    上一条
                  </Button>
                  <Button
                    variant="outline"
                    disabled={
                      items.findIndex((r) => r.id === detail.id) >=
                      items.length - 1
                    }
                    onClick={() => move(1)}
                  >
                    下一条
                  </Button>
                </>
              )}
              {detail &&
                rowActions(detail).map(({ label: a, enabled }) => (
                  <Button key={a} disabled={!enabled} onClick={() => act(a, detail)}>
                    {a}
                  </Button>
                ))}
            </div>
          )}
        >
          {!detail ? (
            error ? (
              <Button variant="outline" onClick={() => refresh((v) => v + 1)}>
                重试
              </Button>
            ) : (
              <DeferredLoading><p>正在读取详情…</p></DeferredLoading>
            )
          ) : (
            <>
              {["reviews", "publications"].includes(module) ? (
                <ContentPreview module={module as "reviews" | "publications"} row={detail} legacy={legacy} />
              ) : (
                module === "accounts" ? <CustomerAccountDetails row={detail} legacy={legacy} onRefresh={() => refresh(value => value + 1)} /> : isInviteList ? <InviteDetails row={detail} /> : <OperationsDetail module={module} row={detail} legacy={legacy} />
              )}
              {stats && (
                <Panel title="作品统计">
                  <DataView data={stats} metricHelp={{
                    conversation_turns: "与该作品关联的所有会话中，当前保留的有效用户发言总数，每条算一轮。",
                    likes: metricDescriptions["点赞"], collections: metricDescriptions["收藏"],
                    heat: "将该作品累计点赞数和阅读次数相加，每次计 100 分，再加作品的基础热度，乘以当前生效的推流倍率。此处展示发布作品的推荐热度。",
                  }} />
                </Panel>
              )}
              {module === "tickets" && <TicketDetails row={detail} command={ticketCommand}
                onStateChange={setConversationState} onUpdate={setDetail} />}
              {module === "accounts" && detail.next_day && (
                <Button onClick={() => void moreDetail()}>
                  更早的活跃记录
                </Button>
              )}
            </>
          )}
        </DetailContainer>
      )}
  </>;
}
