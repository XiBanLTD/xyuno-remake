import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouterState, useNavigate } from "@tanstack/react-router";
import { Command as CommandIcon, Search, ChevronRight } from "lucide-react";
import { modules, groups, configuration, getModule } from "@/app/navigation";
import { Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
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
import { Header } from "@/components/layout/header";
import { Main } from "@/components/layout/main";
import { ThemeSwitch } from "@/components/theme-switch";
import { ConfigDrawer } from "@/components/config-drawer";
import { LayoutProvider, useLayout } from "@/context/layout-provider";
import { getCookie } from "@/lib/cookies";

function BusinessSidebar() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const id = path.split("/")[1] || "overview";
  const currentGroup = getModule(id)?.group;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (currentGroup) setOpenGroups(previous => ({ ...previous, [currentGroup]: true }));
  }, [currentGroup, id]);
  const { collapsible, variant } = useLayout();
  const { setOpenMobile, state, isMobile } = useSidebar();
  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/" search={{}}>
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <CommandIcon className="size-4" />
                </div>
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
          const items = modules.filter((m) => m.group === group);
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
                  <SidebarMenu>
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
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip={configuration.title} isActive={id === configuration.id}>
              <Link to="/$module" params={{module: configuration.id}} search={{}} onClick={() => setOpenMobile(false)}>
                <Icon name={configuration.icon} />
                <span>{configuration.title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <div>
                <Avatar className="size-8 rounded-lg">
                  <AvatarFallback className="rounded-lg">XY</AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-start text-sm leading-tight">
                  <span className="truncate font-semibold">运营管理员</span>
                  <span className="truncate text-xs">芯宇宙</span>
                </div>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
export function Shell({ children }: { children: ReactNode }) {
  const [searchOpen, setSearchOpen] = useState(false);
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
    <LayoutProvider>
      <SidebarProvider defaultOpen={getCookie("sidebar_state") !== "false"}>
        <BusinessSidebar />
        <SidebarInset className="@container/content has-data-[layout=fixed]:h-svh peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]">
          <Header fixed>
            <Button
              variant="outline"
              className="group relative h-8 w-full flex-1 justify-start rounded-md bg-muted/25 text-sm font-normal text-muted-foreground shadow-none hover:bg-accent sm:w-40 sm:pe-12 md:flex-none lg:w-52 xl:w-64"
              onClick={() => setSearchOpen(true)}
            >
              <Search
                aria-hidden="true"
                className="absolute inset-s-1.5 top-1/2 -translate-y-1/2"
                size={16}
              />
              <span className="ms-4">搜索</span>
              <kbd className="pointer-events-none absolute inset-e-[0.3rem] top-[0.3rem] hidden h-5 items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium opacity-100 select-none group-hover:bg-accent sm:flex">
                <span className="text-xs">⌘</span>K
              </kbd>
            </Button>
            <div className="ms-auto flex items-center gap-2">
              <ThemeSwitch />
              <ConfigDrawer />
              <Button
                variant="ghost"
                onClick={() => void navigate({ to: "/sign-out", search: {} })}
              >
                退出
              </Button>
              <Avatar className="size-8">
                <AvatarFallback>XY</AvatarFallback>
              </Avatar>
            </div>
          </Header>
          <Main
            fixed={path === "/tickets"}
            className={isBoard ? "flex min-w-0 flex-1 flex-col gap-3 py-3" : "flex flex-1 flex-col gap-4 sm:gap-6"}
          >
            {children}
          </Main>
        </SidebarInset>
        <CommandDialog open={searchOpen} onOpenChange={setSearchOpen}>
          <CommandInput placeholder="搜索页面…" />
          <CommandList>
            <CommandEmpty>没有找到相关页面。</CommandEmpty>
            {[...groups, configuration.group].map((group) => (
              <CommandGroup heading={group} key={group}>
                {[...modules, configuration]
                  .filter((m) => m.group === group)
                  .map((m) => (
                    <CommandItem
                      key={m.id}
                      value={m.title}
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
    </LayoutProvider>
  );
}
