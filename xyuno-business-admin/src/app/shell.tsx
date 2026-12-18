import { BackLink } from "@/live/shared/back-link";
import { CommandLookup } from "./command-lookup";
import { legacyCanAccess } from "@/live/compat/v0/legacy-product";
import { canSeeV1Module, supportModules } from "./support-access";
import { useAdminTarget } from "@/live/infra/target";
import { GuardedDialog } from '@/components/shared/dialog';
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import { Search, ChevronRight, PanelLeftIcon } from "lucide-react";
import { modules, moduleGroupIcons, systemInfo, getModule } from "@/app/navigation";
import { Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { PersonalProfile, ProfileAvatar } from "@/live/auth/personal-profile";
import { useAdmin } from "@/live/auth/session";
import { str } from "@/live/infra/api";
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
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Collapsible,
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
import { MessageBell, WorkbenchProvider } from "@/live/domains/workbench/workbench-messages";
import { Header } from "@/components/layout/header";
import { HeaderActionTarget } from "@/components/layout/header-action";
import { Main } from "@/components/layout/main";
import { ThemeSwitch } from "@/components/theme-switch";
import { ConfigDrawer } from "@/components/config-drawer";
import { LayoutProvider, useLayout } from "@/context/layout-provider";
import { getCookie } from "@/lib/cookies";

function TargetWorkbenchProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const { profile } = useAdmin();
  return profile.access === "review_tickets" ? children : <WorkbenchProvider active={active}>{children}</WorkbenchProvider>;
}

const SidebarGroupIcon = memo(Icon);

function BusinessSidebar() {
  const { profile } = useAdmin();
  const target = useAdminTarget();
  const visibleModules = (target.version === "v0" || profile.access === "review_tickets") ? modules.filter(item => profile.access === "review_tickets" ? supportModules(profile).includes(item.id) : legacyCanAccess(profile, item.id)) : modules.filter(item => canSeeV1Module(profile, item.id));
  const groups = [...new Set(visibleModules.map(item => item.group))];
  const path = useRouterState({ select: (s) => s.location.pathname });
  const id = path.split("/")[1] || "overview";
  const currentGroup = getModule(id)?.group;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [menuGroup, setMenuGroup] = useState<string | null>(null);
  useEffect(() => {
    // Navigating collapses other groups so the menu stays short; manual toggles still apply until the next page change.
    if (currentGroup) setOpenGroups({ [currentGroup]: true });
  }, [currentGroup, id]);
  const { collapsible, variant } = useLayout();
  const { setOpenMobile, state, isMobile, toggleSidebar } = useSidebar();
  const expanded = isMobile || state === "expanded";
  const toggleLabel = expanded ? "折叠侧边栏" : "展开侧边栏";
  useEffect(() => {
    if (expanded) setMenuGroup(null);
  }, [expanded]);
  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader className="h-16 shrink-0 justify-center">
        <SidebarMenu>
          <SidebarMenuItem>
            <Link to="/" search={{}}
              className="admin-sidebar-motion flex h-12 items-center gap-2 overflow-hidden rounded-md px-2 outline-none transition-[padding] hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:px-0">
              <img src={`${import.meta.env.BASE_URL}brand/starcore.svg`} alt="" width="32" height="32" className="size-8 shrink-0" />
              <span className="business-sidebar-label admin-sidebar-motion font-semibold text-base" data-visible={expanded}>
                芯宇宙管理台
              </span>
            </Link>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="[scrollbar-gutter:stable] group-data-[collapsible=icon]:[scrollbar-gutter:auto]">
        {groups.map((group, index) => {
          const items = visibleModules.filter((m) => m.group === group);
          const groupOpen = openGroups[group] ?? (group === currentGroup || (!currentGroup && index === 0));
          const toggleGroup = () => setOpenGroups(previous => ({ ...previous, [group]: !groupOpen }));
          return (
            <Collapsible key={group} open={groupOpen}
              onOpenChange={open => setOpenGroups(previous => ({ ...previous, [group]: open }))} asChild>
              <SidebarGroup className="shrink-0">
                <DropdownMenu open={!expanded && menuGroup === group}
                  onOpenChange={open => { if (!expanded) setMenuGroup(open ? group : null); }}>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuButton
                      tooltip={group}
                      isActive={!expanded && items.some((m) => m.id === id)}
                      className="admin-sidebar-motion whitespace-nowrap text-xs font-medium text-sidebar-foreground/70"
                      aria-label={group}
                      aria-haspopup={expanded ? undefined : "menu"}
                      aria-expanded={expanded ? groupOpen : menuGroup === group}
                      aria-controls={expanded ? `sidebar-section-${index}` : undefined}
                      onPointerDown={event => {
                        if (expanded) {
                          event.preventDefault();
                          event.currentTarget.focus();
                        }
                      }}
                      onKeyDown={event => {
                        if (expanded && ["Enter", " ", "ArrowDown"].includes(event.key)) {
                          event.preventDefault();
                          if (event.key !== "ArrowDown") toggleGroup();
                        }
                      }}
                      onClick={() => { if (expanded) toggleGroup(); }}
                    >
                      <SidebarGroupIcon name={moduleGroupIcons[group]} />
                      <span className="business-sidebar-label admin-sidebar-motion" data-visible={expanded}>{group}</span>
                      <ChevronRight aria-hidden="true" data-visible={expanded}
                        className={`business-sidebar-chevron admin-sidebar-motion ms-auto size-4 shrink-0 transition-[rotate,opacity] ${groupOpen ? "rotate-90" : ""}`} />
                    </SidebarMenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="right" align="start">
                    <DropdownMenuLabel>{group}</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {items.map((m) => (
                      <DropdownMenuItem key={m.id} asChild>
                        <Link to="/$module" params={{ module: m.id }} search={{}}
                          className={id === m.id ? "bg-accent" : ""}>
                          <Icon name={m.icon} />
                          {m.title}
                        </Link>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <div id={`sidebar-section-${index}`}
                  className="business-sidebar-section admin-sidebar-motion"
                  data-visible={expanded && groupOpen}
                  aria-hidden={!expanded || !groupOpen}
                  inert={!expanded || !groupOpen}>
                  <div className="min-h-0 overflow-hidden">
                    <CollapsibleContent forceMount>
                    <SidebarMenu className="pt-1">
                      {items.map((m) => (
                        <SidebarMenuItem key={m.id}>
                          <SidebarMenuButton asChild isActive={id === m.id} tooltip={m.title}
                            className="admin-sidebar-motion whitespace-nowrap">
                            <Link to="/$module" params={{ module: m.id }} search={{}}
                              onClick={() => setOpenMobile(false)}>
                              <Icon name={m.icon} />
                              <span>{m.title}</span>
                            </Link>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                    </CollapsibleContent>
                  </div>
                </div>
              </SidebarGroup>
            </Collapsible>
          );
        })}
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <SidebarMenu>
          {collapsible !== "none" && (
            <SidebarMenuItem>
              <button
                type="button"
                className="inline-flex h-8 w-fit max-w-full cursor-pointer items-center gap-2 overflow-hidden whitespace-nowrap px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring group-data-[collapsible=offcanvas]:fixed group-data-[collapsible=offcanvas]:start-3 group-data-[collapsible=offcanvas]:bottom-3"
                onClick={toggleSidebar}
                aria-expanded={expanded}
                aria-label={toggleLabel}
                title={toggleLabel}
              >
                <PanelLeftIcon className="size-4 shrink-0" aria-hidden="true" />
                <span className="business-sidebar-label admin-sidebar-motion" data-visible={expanded}>折叠侧边栏</span>
              </button>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function PageBreadcrumb({ path, compactMobile = false }: { path: string; compactMobile?: boolean }) {
  const id = path.replace(/^\/|\/$/g, "");
  const page = getModule(id || "overview");
  const linkStyle = "truncate rounded-sm hover:text-foreground hover:underline focus-visible:outline-ring";
  return (
    <nav aria-label="面包屑导航" className="min-w-0 text-sm">
      <ol className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
        {id && <>
          <li className={compactMobile ? "hidden shrink-0 sm:block" : "shrink-0"}><Link to="/" search={{}} activeOptions={{ exact: true }} className={linkStyle}>首页</Link></li>
          <li aria-hidden="true" className={compactMobile ? "hidden sm:block" : undefined}>/</li>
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
  const visibleModules = limitedMenu ? modules.filter(item => profile.access === "review_tickets" ? supportModules(profile).includes(item.id) : legacyCanAccess(profile, item.id)) : modules.filter(item => canSeeV1Module(profile, item.id));
  const groups = [...new Set(visibleModules.map(item => item.group))];
  const [confirmReset,setConfirmReset]=useState(false);
  const [resetting,setResetting]=useState(false);
  const [resetError,setResetError]=useState("");
  const avatarButton = useRef<HTMLButtonElement>(null);
  const nextPanel = useRef<"profile" | "settings" | null>(null);
  const [accountPanel, setAccountPanel] = useState<"profile" | "settings" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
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
    <TargetWorkbenchProvider active={["/", "/overview", "/messages"].includes(path)}><LayoutProvider>
      <SidebarProvider defaultOpen={getCookie("sidebar_state") !== "false"}>
        <BusinessSidebar />
        <SidebarInset className="@container/content has-data-[layout=fixed]:h-svh peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]">


          <Header fixed className={!isV0 ? "max-sm:[&>div]:grid-cols-[minmax(0,1fr)_auto_auto] max-sm:[&>div]:gap-1 max-sm:[&>div]:px-2" : undefined}>
            <div className="flex min-w-0 items-center gap-1">
              <SidebarTrigger variant="outline" className="size-8 me-1 sm:me-3 md:hidden" aria-label="打开侧栏" />
              <PageBreadcrumb path={path} compactMobile={!isV0} />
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
            <div className={isV0 ? "flex items-center justify-self-end gap-2" : "flex items-center justify-self-end gap-1 sm:gap-2"}>
              <span className={isV0 ? "rounded-md border px-2 py-1 text-xs whitespace-nowrap" : "rounded-md border px-1 py-1 text-xs whitespace-nowrap sm:px-2"} title={isV0 ? undefined : target.label}>{isV0 ? target.label : <><span className="sm:hidden">v1</span><span className="hidden sm:inline">{target.label}</span></>}</span>
              {profile.access !== "review_tickets" && <MessageBell />}
              <ThemeSwitch />
              {limitedMenu ? <Button variant="outline" size="sm" aria-label="退出并切换版本" onClick={() => void navigate({ to: "/sign-out", search: {} })}><span className="sm:hidden">切换版本</span><span className="hidden sm:inline">退出并切换版本</span></Button> : <DropdownMenu>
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
                  <DropdownMenuItem onSelect={() => { nextPanel.current = "profile"; }}><Icon name="user" />个人资料</DropdownMenuItem>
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
            <HeaderActionTarget.Provider value={headerActionTarget}><BackLink />{children}</HeaderActionTarget.Provider>
          </Main>
        </SidebarInset>
        <CommandDialog open={searchOpen} onOpenChange={open => { setSearchOpen(open); if (!open) setSearchText(""); }}>
          <CommandInput placeholder="搜索页面，或输入工单、账号、模型编号…" value={searchText} onValueChange={setSearchText} />
          <CommandList>
            <CommandEmpty>没有找到相关页面。</CommandEmpty>
            <CommandLookup query={searchText} close={() => { setSearchOpen(false); setSearchText(""); }} />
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
