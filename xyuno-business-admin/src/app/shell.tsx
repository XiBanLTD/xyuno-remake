import { legacyCanAccess } from "@/live/v0/legacy-product";
import { useAdminTarget } from "@/live/target";
import { demoMode } from '@/demo/mode';
import { GuardedDialog } from '@/components/shared/dialog';
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import { Search, ChevronRight } from "lucide-react";
import { modules, systemInfo, getModule } from "@/app/navigation";
import { Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { PersonalProfile, ProfileAvatar } from "@/live/personal-profile";
import { useAdmin } from "@/live/session";
import { str } from "@/live/api";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "@/components/ui/command";
import {
  Sidebar,
  SidebarProvider,
  SidebarInset,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { MessageBell, WorkbenchProvider } from "@/live/workbench-messages";
import { Header } from "@/components/layout/header";
import { HeaderActionTarget } from "@/components/layout/header-action";
import { Main } from "@/components/layout/main";
import { ThemeSwitch } from "@/components/theme-switch";
import { ConfigDrawer } from "@/components/config-drawer";
import { LayoutProvider, useLayout } from "@/context/layout-provider";
import { getCookie } from "@/lib/cookies";

function TargetWorkbenchProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const target = useAdminTarget();
  const { profile } = useAdmin();
  return target.version === "v0" || profile.access === "review_tickets" ? children : <WorkbenchProvider active={active}>{children}</WorkbenchProvider>;
}

function BusinessSidebar() {
  const { profile } = useAdmin();
  const target = useAdminTarget();
  const visibleModules = (target.version === "v0" || profile.access === "review_tickets") ? modules.filter(item => legacyCanAccess(profile, item.id)) : modules;
  const groups = [...new Set(visibleModules.map(item => item.group))];
  const path = useRouterState({ select: (s) => s.location.pathname });
  const id = path.split("/")[1] || "overview";
  const currentGroup = getModule(id)?.group;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (currentGroup) setOpenGroups(previous => ({ ...previous, [currentGroup]: true }));
  }, [currentGroup, id]);
  const { collapsible, variant } = useLayout();
  const { setOpenMobile, state, isMobile } = useSidebar();
  const expanded = isMobile || state === "expanded";
  const toggleLabel = expanded ? "收起侧栏" : "展开侧栏";
  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/" search={{}}>
                <img src={`${import.meta.env.BASE_URL}brand/starcore.svg`} alt="" width="32" height="32" className="size-8 shrink-0" />
                <span className="truncate font-semibold text-base">
                  芯宇宙管理台
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {groups.map((group, index) => {
          const items = visibleModules.filter((m) => m.group === group);
          if (state === "collapsed" && !isMobile)
            return (
              <SidebarGroup key={group}>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <SidebarMenuButton
                          tooltip={group}
                          isActive={items.some((m) => m.id === id)}
                        >
                          <Icon name={items[0].icon} />
                          <span>{group}</span>
                        </SidebarMenuButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="right" align="start">
                        <DropdownMenuLabel>{group}</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        {items.map((m) => (
                          <DropdownMenuItem key={m.id} asChild>
                            <Link
                              to="/$module"
                              params={{ module: m.id }}
                              search={{}}
                              className={id === m.id ? "bg-accent" : ""}
                            >
                              <Icon name={m.icon} />
                              {m.title}
                            </Link>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroup>
            );
          return (
            <Collapsible
              key={group}
              open={openGroups[group] ?? (group === currentGroup || (!currentGroup && index === 0))}
              onOpenChange={open => setOpenGroups(previous => ({ ...previous, [group]: open }))}
              className="group/collapsible"
              asChild
            >
              <SidebarGroup>
                <SidebarGroupLabel asChild>
                  <CollapsibleTrigger className="w-full cursor-pointer hover:bg-sidebar-accent hover:text-sidebar-accent-foreground">
                    {group}
                    <ChevronRight className="ms-auto size-4 transition-transform group-data-[state=open]/collapsible:rotate-90" />
                  </CollapsibleTrigger>
                </SidebarGroupLabel>
                <CollapsibleContent className="CollapsibleContent">
                  <SidebarMenu className="pt-1">
                    {items.map((m) => (
                      <SidebarMenuItem key={m.id}>
                        <SidebarMenuButton
                          asChild
                          isActive={id === m.id}
                          tooltip={m.title}
                        >
                          <Link
                            to="/$module"
                            params={{ module: m.id }}
                            search={{}}
                            onClick={() => setOpenMobile(false)}
                          >
                            <Icon name={m.icon} />
                            <span>{m.title}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </CollapsibleContent>
              </SidebarGroup>
            </Collapsible>
          );
        })}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          {collapsible !== "none" && (
            <SidebarMenuItem>
              <SidebarTrigger
                variant="outline"
                className="size-8 group-data-[collapsible=offcanvas]:fixed group-data-[collapsible=offcanvas]:start-3 group-data-[collapsible=offcanvas]:bottom-3"
                aria-expanded={expanded}
                aria-label={toggleLabel}
                title={toggleLabel}
              />
            </SidebarMenuItem>
          )}
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function PageBreadcrumb({ path }: { path: string }) {
  const id = path.replace(/^\/|\/$/g, "");
  const page = getModule(id || "overview");
  const linkStyle = "truncate rounded-sm hover:text-foreground hover:underline focus-visible:outline-ring";
  return (
    <nav aria-label="面包屑导航" className="min-w-0 text-sm">
      <ol className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
        {id && <>
          <li className="shrink-0"><Link to="/" search={{}} activeOptions={{ exact: true }} className={linkStyle}>首页</Link></li>
          <li aria-hidden="true">/</li>
        </>}
        <li className="min-w-0 truncate font-medium text-foreground">
          {page ? (
            <Link to="/$module" params={{ module: page.id }} search={{}} aria-current="page" className={linkStyle}>{page.title}</Link>
          ) : id === "messages" ? (
            <Link to="/messages" search={{}} aria-current="page" className={linkStyle}>消息中心</Link>
          ) : (
            <span aria-current="page">{id === "sign-out" ? "退出" : "页面不存在"}</span>
          )}
        </li>
      </ol>
    </nav>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { profile } = useAdmin();
  const target = useAdminTarget();
  const isV0 = target.version === "v0";
  const limitedMenu = isV0 || profile.access === "review_tickets";
  const visibleModules = limitedMenu ? modules.filter(item => legacyCanAccess(profile, item.id)) : modules;
  const groups = [...new Set(visibleModules.map(item => item.group))];
  const [confirmReset,setConfirmReset]=useState(false);
  const [resetting,setResetting]=useState(false);
  const [resetError,setResetError]=useState("");
  async function clearDemo() {
    if(resetting)return;
    setResetting(true);setResetError("");
    try {
      const {resetDemo}=await import("@/demo/state");
      // Clear all demo accounts and sessions atomically before remounting the sign-in page.
      await navigator.locks.request("xyuno-business-demo-product", resetDemo);
      location.replace(import.meta.env.BASE_URL);
    } catch(error) {
      setResetError(error instanceof Error ? error.message : "本机演示数据重置失败。");
      setResetting(false);
    }
  }
  const avatarButton = useRef<HTMLButtonElement>(null);
  const nextPanel = useRef<"profile" | "settings" | null>(null);
  const [accountPanel, setAccountPanel] = useState<"profile" | "settings" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [headerActionTarget, setHeaderActionTarget] = useState<HTMLSpanElement | null>(null);
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const isBoard = ["/", "/overview", "/dashboard"].includes(path);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen((p) => !p);
      }
    };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
  return (
    <TargetWorkbenchProvider active={!isV0 && ["/", "/overview", "/messages"].includes(path)}><LayoutProvider>
      <SidebarProvider defaultOpen={getCookie("sidebar_state") !== "false"}>
        <BusinessSidebar />
        <SidebarInset className="@container/content has-data-[layout=fixed]:h-svh peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]">
          {demoMode && <div className="flex items-center justify-between gap-2 border-b bg-muted/60 px-4 py-1 text-xs text-muted-foreground"><span>本机演示数据</span><button className="underline underline-offset-2" onClick={()=>setConfirmReset(true)}>重置演示数据</button></div>}
          {confirmReset && <GuardedDialog title="重置本机演示数据？" busy={resetting}
            description="此浏览器保存的演示账号和业务操作将被清除，并退出演示管理台。"
            onClose={()=>{setConfirmReset(false);setResetError("")}}
            footer={<Button disabled={resetting} onClick={()=>void clearDemo()}>{resetting?"正在重置…":"确认重置"}</Button>}>
            {resetError && <p role="alert" className="text-destructive">{resetError}</p>}
          </GuardedDialog>}
          <Header fixed>
            <div className="flex min-w-0 items-center gap-1">
              <SidebarTrigger variant="outline" className="size-8 me-1 sm:me-3 md:hidden" aria-label="打开侧栏" />
              <PageBreadcrumb path={path} />
              <span ref={setHeaderActionTarget} className="flex shrink-0 empty:hidden" />
            </div>
            <Button
              variant="outline"
              size="icon"
              aria-label="搜索页面"
              className="group size-8 rounded-md bg-muted/25 text-sm font-normal text-muted-foreground shadow-none hover:bg-accent sm:w-40 sm:justify-start sm:px-2 lg:w-52 xl:w-64"
              onClick={() => setSearchOpen(true)}
            >
              <Search aria-hidden="true" size={16} />
              <span className="hidden sm:inline">搜索</span>
              <kbd className="pointer-events-none ms-auto hidden h-5 items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium select-none group-hover:bg-accent sm:flex">
                <span className="text-xs">⌘</span>K
              </kbd>
            </Button>
            <div className="flex items-center justify-self-end gap-2">
              <span className="rounded-md border px-2 py-1 text-xs whitespace-nowrap">{target.label}</span>
              {!limitedMenu && <MessageBell />}
              <ThemeSwitch />
              {limitedMenu ? <Button variant="outline" size="sm" onClick={() => void navigate({ to: "/sign-out", search: {} })}>退出并切换版本</Button> : <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button ref={avatarButton} size="icon" variant="ghost" aria-label="用户菜单" className="rounded-full">
                    <ProfileAvatar src={str(profile.avatar)} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-36 [&_[aria-hidden]>svg]:size-4 [&_svg]:stroke-[1.5]" onCloseAutoFocus={event => {
                  if (!nextPanel.current) return;
                  event.preventDefault();
                  avatarButton.current?.focus();
                  setAccountPanel(nextPanel.current);
                  nextPanel.current = null;
                }}>
                  <DropdownMenuItem onSelect={() => { nextPanel.current = "profile"; }}><Icon name="user" />个人信息</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => { nextPanel.current = "settings"; }}><Icon name="settings" />设置</DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/$module" params={{ module: systemInfo.id }} search={{}}><Icon name="info" />{systemInfo.title}</Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void navigate({ to: "/sign-out", search: {} })}><Icon name="log-out" />退出</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>}
              {accountPanel === "profile" && <PersonalProfile close={() => setAccountPanel(null)} />}
              <ConfigDrawer open={accountPanel === "settings"} onClose={() => setAccountPanel(null)}
                onCloseAutoFocus={event => { event.preventDefault(); avatarButton.current?.focus(); }} />
            </div>
          </Header>
          <Main
            fluid
            className={isBoard ? "flex min-w-0 flex-1 flex-col gap-3 py-3" : "flex flex-1 flex-col gap-4 sm:gap-6"}
          >
            <HeaderActionTarget.Provider value={headerActionTarget}>{children}</HeaderActionTarget.Provider>
          </Main>
        </SidebarInset>
        <CommandDialog open={searchOpen} onOpenChange={setSearchOpen}>
          <CommandInput placeholder="搜索页面…" />
          <CommandList>
            <CommandEmpty>没有找到相关页面。</CommandEmpty>
            {[...groups, ...(limitedMenu ? [] : [systemInfo.group])].map((group) => (
              <CommandGroup heading={group} key={group}>
                {[...visibleModules, ...(limitedMenu ? [] : [systemInfo])]
                  .filter((m) => m.group === group)
                  .map((m) => (
                    <CommandItem
                      key={m.id}
                      value={m.title}
                      keywords={m.id === systemInfo.id ? ["功能状态"] : undefined}
                      onSelect={() => {
                        void navigate({
                          to: "/$module",
                          params: { module: m.id },
                          search: {},
                        });
                        setSearchOpen(false);
                      }}
                    >
                      <Icon name={m.icon} />
                      {m.title}
                    </CommandItem>
                  ))}
              </CommandGroup>
            ))}
          </CommandList>
        </CommandDialog>
      </SidebarProvider>
    </LayoutProvider></TargetWorkbenchProvider>
  );
}
