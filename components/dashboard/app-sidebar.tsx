"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  BookHeartIcon, BlocksIcon, BrainIcon, CheckCircle2Icon, GaugeIcon, LayoutDashboardIcon, LibraryIcon, LockIcon, HeadphonesIcon, UsersIcon,
  LifeBuoyIcon, MoreHorizontalIcon, PencilIcon, PinIcon, PinOffIcon, PowerIcon, PowerOffIcon, SearchIcon, SettingsIcon, SquarePenIcon, SunMoonIcon, Trash2Icon,
  RotateCcwIcon, TimerOffIcon, TimerIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type FocusEvent, type MouseEvent } from "react";
import { useAction, useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { ChatSummary } from "@/convex/dashboard";
import { ACTIVE_CHAT, useSession } from "@/lib/session";
import type { EngineKind } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarRail,
  useSidebar, useSidebarFolded,
} from "@/components/ui/sidebar";
import { usePalette } from "./command-palette";
import { useChats } from "./chat-list";
import { removeWithUndo, useRemoving } from "./undo-remove";
import { warmScreen } from "./warm";
import { ChannelIcon, PerryMark } from "./common";
import { HistoryButtons } from "./history-buttons";
import { StatusIndicator, statusLabel } from "./status-indicator";
import { useNeedsYouCount } from "./needs-you-count";
import { UpdateControl } from "./updates";
import { PauseMenuItem, PauseNotice, usePause } from "./pause";
import { PerryHead } from "./perry-image";
import { MoveToProject, NewProjectDialog, ProjectFolders } from "./projects";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GetStarted } from "./get-started";
import { deletesIn, deletesInShort, SettledChats, settlesByItself, useSettle, whyNotSettle } from "./settle";

/** How many chats show before "Show all", so a long history stays scannable. */
const CHAT_PAGE = 25;

export function AppSidebar() {
  const { dashboardKey } = useSession();
  const pathname = usePathname()!;
  const palette = usePalette();
  const { setOpenMobile, isMobile } = useSidebar();
  const { label } = useShortcuts();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const assistant = status?.assistantName ?? "Perry";
  const count = useNeedsYouCount();
  const peek = useBoardRail(pathname.startsWith("/board"));

  // On a phone the sidebar is a sheet; going somewhere closes it.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);

  return (
    <Sidebar collapsible="icon" variant="sidebar" peek={peek.open} {...peek.handlers} {...(isMobile ? {} : { onClick: blurClickedLink })}>
      {/* In the desktop app on macOS, the traffic lights' row (app/globals.css). */}
      <SidebarHeader className="pb-0" data-desktop-bar="sidebar">
        <SidebarMenu>
          <SidebarMenuItem className="flex items-center gap-2 group-data-[collapsible=icon]:flex-col">
            {/* Peeking open over the Board, each row stays where its icon was in the rail: the name's row is the mark's height, and Search keeps a row of its own. */}
            <SidebarMenuButton size="lg" render={<Link href="/chat" />} tooltip={assistant} className="min-w-0 flex-1 gap-2.5 group-data-[collapsible=icon]:flex-none group-data-peek:h-8 group-data-peek:p-0">
              <PerryMark art="sm" className="size-8" />
              <span className="truncate text-md font-semibold tracking-[-0.01em]" translate="no">{assistant}</span>
            </SidebarMenuButton>
            {/* In the desktop app, back and forward beside the name, as T3 Code's app has them (app/globals.css). */}
            <HistoryButtons />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu className="gap-0.5">
              {/* New chat and Search share a row: New chat the most of it, Search an icon beside it; stacked when the sidebar is icons. */}
              <SidebarMenuItem className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:gap-0.5 group-data-peek:flex-col group-data-peek:items-stretch group-data-peek:gap-0.5" data-new-chat-row>
                <div className="relative min-w-0 flex-1 group-data-[collapsible=icon]:flex-none group-data-peek:flex-none">
                  <SidebarMenuButton render={<Link href="/chat" />} isActive={pathname === "/chat"} tooltip="New chat">
                    <SquarePenIcon />
                    <span>New chat</span>
                  </SidebarMenuButton>
                  <SidebarMenuBadge className="opacity-0 transition-opacity max-md:hidden group-hover/menu-item:opacity-100">
                    <Kbd className="h-5">{label("newChat")}</Kbd>
                  </SidebarMenuBadge>
                </div>
                <Tooltip>
                  <TooltipTrigger render={<SidebarMenuButton onClick={palette.open} aria-label="Search" aria-keyshortcuts="Control+K Meta+K" className="w-11 shrink-0 justify-center group-data-peek:w-full group-data-peek:justify-start" />}>
                    <SearchIcon />
                    <span aria-hidden className="hidden group-data-peek:inline">Search</span>
                  </TooltipTrigger>
                  <TooltipContent side="right">Search · {label("palette")}</TooltipContent>
                </Tooltip>
              </SidebarMenuItem>
              {/* The Board holds what Needs you and Work did: its count is what waits on you. */}
              <SidebarMenuItem>
                <SidebarMenuButton render={<WarmLink href="/board" />} isActive={pathname.startsWith("/board")} tooltip={count ? `Board · ${count} need you` : "Board · What Perry is doing"}
                  aria-label={count ? `Board: ${count} need you` : "Board: what Perry is doing"}>
                  <LayoutDashboardIcon />
                  <span>Board</span>
                </SidebarMenuButton>
                {count > 0 && <SidebarMenuBadge className="bg-warning-soft px-1.5 text-warning" aria-hidden data-needs-you-count>{count}</SidebarMenuBadge>}
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton render={<WarmLink href="/todos" />} isActive={pathname === "/todos"} tooltip="To-dos">
                  <CheckCircle2Icon />
                  <span>To-dos</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {/* Riff is retired (issue #557): hidden from the sidebar, its pages and code kept.
              <SidebarMenuItem>
                <SidebarMenuButton render={<WarmLink href="/live" />} isActive={pathname.startsWith("/live")} tooltip="Riff">
                  <FilePenLineIcon />
                  <span>Riff</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              */}
              <SidebarMenuItem>
                <SidebarMenuButton render={<WarmLink href="/meetings" />} isActive={pathname.startsWith("/meetings")} tooltip="Meetings">
                  <HeadphonesIcon />
                  <span>Meetings</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton render={<Link href="/people" />} isActive={pathname.startsWith("/people")} tooltip="People">
                  <UsersIcon />
                  <span>People</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton render={<WarmLink href="/library" />} isActive={pathname.startsWith("/library")} tooltip="Library · Files" aria-label="Library: files">
                  <LibraryIcon />
                  <span>Library</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <ChatGroups />
      </SidebarContent>
      <SidebarFooter className="gap-0.5">
        <GetStarted />
        <PauseNotice />
        <DesktopPet />
        <AccountMenu />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** A link to a screen that starts loading it on hover, focus or press (warm.ts). */
function WarmLink({ href, onPointerEnter, onPointerLeave, onFocus, onPointerDown, ...props }: ComponentProps<typeof Link> & { href: string }) {
  const client = useConvex();
  const { dashboardKey } = useSession();
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const warm = () => { cancel.current?.(); cancel.current = warmScreen(client, dashboardKey, href); };
  const stop = () => { cancel.current?.(); cancel.current = undefined; };
  // A caller's own handlers still run (a tooltip opens on the same focus and pointer events).
  return <Link {...props} href={href}
    onPointerEnter={(event) => { onPointerEnter?.(event); warm(); }} onPointerLeave={(event) => { onPointerLeave?.(event); stop(); }}
    onFocus={(event) => { onFocus?.(event); warm(); }} onPointerDown={(event) => { onPointerDown?.(event); warm(); }} />;
}

/**
 * A link clicked with a pointer lets go of focus. Otherwise it keeps it, and whatever later hands focus back to it
 * draws the keyboard's ring there: closing the ⌘K palette or a dialog opened from a shortcut returns focus to it
 * after a key press, so the page's icon in the rail wore a ring nobody asked for. Tab still carries on from the
 * link (the browser keeps its place), and Enter on it keeps focus there.
 */
function blurClickedLink(event: MouseEvent<HTMLElement>) {
  if (event.detail === 0) return;
  const link = (event.target as Element).closest("a");
  if (link instanceof HTMLElement) link.blur();
}

/**
 * On the Board the sidebar folds to its icons, so the board's own columns have the room; it unfolds over the
 * page while the pointer or focus is on it, and the toggle (or ⌘B) still opens it for good. Leaving the Board
 * puts it back as it was.
 */
function useBoardRail(onBoard: boolean) {
  const { open, setOpen, isMobile } = useSidebar();
  // Opened on the Board, it starts folded (shell.tsx), and was open before as far as anyone knows.
  const before = useRef<boolean | null>(onBoard ? true : null);
  const [peek, setPeek] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (onBoard && before.current === null) { before.current = open; if (open) setOpen(false); }
    if (!onBoard && before.current !== null) { if (before.current && !open) setOpen(true); before.current = null; }
    // Only the route decides; a toggle on the Board is the owner's to keep.
  }, [onBoard]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (!onBoard) setPeek(false); }, [onBoard]);
  const show = (value: boolean, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPeek(value), delay);
  };
  const live = onBoard && !open && !isMobile;
  return {
    open: live && peek,
    handlers: live ? {
      // A short wait, so a pointer passing on its way to the board does not open it.
      onPointerEnter: () => show(true, 150),
      onPointerLeave: () => show(false, 120),
      // The keyboard's focus only: a press focuses the icon too, and opening then would move it from under the pointer.
      onFocus: (event: FocusEvent) => { if ((event.target as Element).matches(":focus-visible")) show(true, 0); },
      onBlur: (event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) show(false, 0); },
    } : {},
  };
}

function ChatGroups() {
  const pathname = usePathname()!;
  const listed = useChats();
  const removing = useRemoving();
  const all = useMemo(() => listed?.filter((chat) => !chat.systemJob && !chat.isAgent && !removing.has(chat.id)), [listed, removing]);
  const [showAll, setShowAll] = useState(false);
  const [renaming, setRenaming] = useState<ChatSummary | null>(null);
  const deleteChat = useDeleteChat();
  /** A project being made, and the chat that moves into it, if any. */
  const [creating, setCreating] = useState<{ chat?: ChatSummary["id"] } | null>(null);
  // Settling is lifted out of the rows (it reads the address, which would re-render every row on navigation);
  // rows get one stable callback that calls the latest of it.
  const settleNow = useSettle();
  const latestSettle = useRef(settleNow);
  latestSettle.current = settleNow;
  const onSettle = useCallback((chat: ChatSummary, how: "settle" | "unsettle" | "keepOpen") => { void latestSettle.current[how](chat); }, []);
  const onNewProject = useCallback((chat: ChatSummary["id"]) => setCreating({ chat }), []);
  // Rows are memoized and keep their chat object while it says the same (chat-list.ts), so a change to one chat
  // re-renders that row alone; only the open chat's row and the one before it re-render on navigation.
  const openId = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : null;
  const row = useCallback((chat: ChatSummary) => (
    <ChatRow key={chat.id} chat={chat} active={chat.id === openId} onRename={setRenaming} onDelete={deleteChat} onNewProject={onNewProject} onSettle={onSettle} />
  ), [openId, deleteChat, onNewProject, onSettle]);
  // Settled chats fold into their own section, out of the folders and the list (settle.tsx).
  const open = useMemo(() => all?.filter((chat) => chat.settledAt === undefined), [all]);
  const settled = useMemo(() => all?.filter((chat) => chat.settledAt !== undefined) ?? [], [all]);
  // A project's chats are in its folder, not in the list.
  // A project being deleted (its Undo still showing) already gives its chats back here.
  const chats = useMemo(() => open?.filter((chat) => !chat.projectId || removing.has(chat.projectId)), [open, removing]);

  // One plain list, newest first, with the pinned ones on top; a pin marks them, not a heading.
  const { pinned, shown } = useMemo(() => {
    const newest = [...(chats ?? [])].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    const rest = newest.filter((chat) => !chat.pinned);
    return { pinned: newest.filter((chat) => chat.pinned), shown: showAll ? rest : rest.slice(0, CHAT_PAGE) };
  }, [chats, showAll]);
  const hidden = chats ? chats.filter((chat) => !chat.pinned).length - CHAT_PAGE : 0;

  if (chats === undefined) {
    return (
      <SidebarGroup className="group-data-[collapsible=icon]:hidden" aria-busy>
        <SidebarGroupLabel>Chats</SidebarGroupLabel>
        <SidebarMenu>{Array.from({ length: 8 }, (_, index) => <SidebarMenuItem key={index}><SidebarMenuSkeleton /></SidebarMenuItem>)}</SidebarMenu>
      </SidebarGroup>
    );
  }
  return (
    <>
      <ProjectFolders chats={open} row={row} onNewProject={() => setCreating({})} />
      {/* Headed like Projects above, so the chats outside a project don't read as part of the last one. */}
      <SidebarGroup className="group-data-[collapsible=icon]:hidden">
        <SidebarGroupLabel>Chats</SidebarGroupLabel>
        {!chats.length && <p className="px-2 py-1 text-sm text-muted-foreground">{settled.length ? "All settled. Start a new chat, or open one from Settled below." : "No chats yet. Start one with New chat above."}</p>}
        {pinned.length > 0 && <SidebarMenu aria-label="Pinned">{pinned.map(row)}</SidebarMenu>}
        {chats.length > 0 && <SidebarMenu aria-label="Chats" data-chat-list>{shown.map(row)}</SidebarMenu>}
      </SidebarGroup>
      {hidden > 0 && !showAll && (
        <div className="px-4 pb-3 group-data-[collapsible=icon]:hidden">
          <Button variant="link" size="sm" className="h-auto px-0 text-sidebar-foreground/70" onClick={() => setShowAll(true)}>
            Show {hidden} older {hidden === 1 ? "chat" : "chats"}
          </Button>
        </div>
      )}
      <SettledChats chats={settled} row={row} />
      <RenameDialog chat={renaming} onClose={() => setRenaming(null)} />
      <NewProjectDialog open={creating !== null} chat={creating?.chat} onClose={() => setCreating(null)} />
    </>
  );
}

type RowProps = {
  chat: ChatSummary;
  active: boolean;
  onRename: (chat: ChatSummary) => void;
  onDelete: (chat: ChatSummary) => void;
  onNewProject: (chat: ChatSummary["id"]) => void;
  onSettle: (chat: ChatSummary, how: "settle" | "unsettle" | "keepOpen") => void;
};

/** One chat in the sidebar. Memoized: its props keep their identity unless this chat, or whether it is open, changed. */
const ChatRow = memo(function ChatRow({ chat, active, onRename, onDelete, onNewProject, onSettle }: RowProps) {
  const { dashboardKey } = useSession();
  const client = useConvex();
  const cancelWarm = useRef<(() => void) | undefined>(undefined);
  const cancel = () => { cancelWarm.current?.(); cancelWarm.current = undefined; };
  // Hover, focus or a press starts loading the chat (client/backend.ts waits a moment, so passing over does not).
  const warm = () => {
    cancel();
    cancelWarm.current = client.scheduleChatPrefetch(dashboardKey, chat.id);
  };
  useEffect(() => () => cancelWarm.current?.(), [client, dashboardKey, chat.id]);
  const setPinned = useMutation(api.dashboard.setChatPinned).withOptimisticUpdate((store, args) => {
    const list = store.getQuery(api.dashboard.listChats, { key: args.key });
    if (list) store.setQuery(api.dashboard.listChats, { key: args.key }, list.map((item) => item.id === args.id ? { ...item, pinned: args.pinned } : item));
  });
  const pin = () => void setPinned({ key: dashboardKey, id: chat.id, pinned: !chat.pinned })
    .catch((cause) => toast.error(`Couldn't ${chat.pinned ? "unpin" : "pin"} it: ${errorText(cause)}`));

  const settled = chat.settledAt !== undefined;
  const cannotSettle = settled ? null : whyNotSettle(chat);
  const said = statusLabel(chat.status, chat.unseen && !active) || (chat.deletesAt !== undefined ? deletesIn(chat.deletesAt) : "");
  const row = (
    <SidebarMenuButton render={<Link href={`/chat/${chat.id}`} onPointerEnter={warm} onPointerLeave={cancel} onFocus={warm} onBlur={cancel} />} isActive={active}
      className={cn(chat.unseen && !active && "font-semibold")}
      aria-current={active ? "page" : undefined} data-chat-row={chat.id}>
      {chat.pinned && <PinIcon role="img" aria-label="Pinned" className="text-muted-foreground" />}
      <ChannelIcon channel={chat.channel} />
      <span className={cn("min-w-0 flex-1 truncate", chat.naming && "shimmer motion-reduce:shimmer-none")} aria-busy={chat.naming || undefined}>{chat.title}</span>
      {/* Beside the menu, including while the row is hovered; the title truncates first. */}
      <StatusIndicator status={chat.status} unseen={chat.unseen && !active} since={chat.workingSince} tip={false} />
      {chat.deletesAt !== undefined && <span className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-label={deletesIn(chat.deletesAt)}>{deletesInShort(chat.deletesAt)}</span>}
    </SidebarMenuButton>
  );

  return (
    <SidebarMenuItem>
      {said ? (
        <Tooltip>
          <TooltipTrigger render={row} />
          <TooltipContent side="right">{said}</TooltipContent>
        </Tooltip>
      ) : row}
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={`Options for ${chat.title}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="w-44">
          <DropdownMenuItem onClick={pin}>{chat.pinned ? <PinOffIcon /> : <PinIcon />}{chat.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => onRename(chat)}><PencilIcon />Rename</DropdownMenuItem>
          {settled
            ? <DropdownMenuItem onClick={() => onSettle(chat, "unsettle")}><RotateCcwIcon />Unsettle</DropdownMenuItem>
            : <DropdownMenuItem disabled={Boolean(cannotSettle)} title={cannotSettle ?? undefined} onClick={() => onSettle(chat, "settle")}><CheckCircle2Icon />Settle</DropdownMenuItem>}
          {settlesByItself(chat) && !settled && (
            <DropdownMenuItem onClick={() => onSettle(chat, "keepOpen")}>{chat.autoSettleOff ? <TimerIcon /> : <TimerOffIcon />}{chat.autoSettleOff ? "Allow auto-settle" : "Don't auto-settle"}</DropdownMenuItem>
          )}
          {/* A Telegram or WhatsApp chat goes on as long as the app is paired; its messages are already on the phone. */}
          {chat.channel === "web" && <>
            <MoveToProject chat={chat} onNewProject={() => onNewProject(chat.id)} />
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => onDelete(chat)}><Trash2Icon />Delete</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
});

export function RenameDialog({ chat, onClose }: { chat: { id: ChatSummary["id"]; title: string } | null; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const renameChat = useMutation(api.dashboard.renameChat).withOptimisticUpdate((store, args) => {
    const list = store.getQuery(api.dashboard.listChats, { key: args.key });
    if (list) store.setQuery(api.dashboard.listChats, { key: args.key }, list.map((item) => item.id === args.id ? { ...item, title: args.title.trim(), naming: false } : item));
  });
  useEffect(() => { if (chat) setTitle(chat.title); }, [chat]);
  const empty = !title.trim();

  const save = async () => {
    if (!chat || empty) return;
    setSaving(true);
    try {
      await renameChat({ key: dashboardKey, id: chat.id, title });
      onClose();
    } catch (cause) {
      // What was typed stays, to fix or try again.
      toast.error(`Couldn't rename it: ${errorText(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={chat !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Rename chat</DialogTitle></DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="contents">
          <Input aria-label="Chat name" value={title} maxLength={100} autoFocus required aria-invalid={empty || undefined}
            onChange={(event) => setTitle(event.target.value)} onFocus={(event) => event.currentTarget.select()} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving || empty} aria-busy={saving || undefined}>{saving && <Spinner />}Rename</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete a chat with Undo (undo-remove.ts): it leaves the list at once, and the chat open on it goes to a new
 * one; Undo brings it back, and back to it. A chat still working can't be deleted, which is said at once.
 */
export function useDeleteChat() {
  const { dashboardKey } = useSession();
  const client = useConvex();
  const router = useRouter();
  // Read when deleting, not a dependency: the callback keeps its identity across navigation, so memoized rows
  // that take it do not all re-render on each one.
  const path = usePathname();
  const pathname = useRef(path);
  pathname.current = path;
  return useCallback((chat: { id: ChatSummary["id"]; title: string; status?: ChatSummary["status"] }) => {
    if (chat.status === "running" || chat.status === "needs-approval") {
      toast.error("Wait for this chat to finish before deleting it.");
      return;
    }
    const open = pathname.current === `/chat/${chat.id}`;
    if (open) router.replace("/chat");
    try { if (window.localStorage.getItem(ACTIVE_CHAT) === chat.id) window.localStorage.removeItem(ACTIVE_CHAT); }
    catch { /* browser storage unavailable: nothing to forget */ }
    removeWithUndo(client, {
      id: chat.id,
      path: "dashboard:deleteChat",
      args: { key: dashboardKey, id: chat.id },
      message: `Deleted “${chat.title}”`,
      onUndo: () => { if (open) router.push(`/chat/${chat.id}`); },
    });
  }, [client, dashboardKey, router]);
}

/** The chat header's Delete (chat-screen.tsx): no question first any more, the chat goes with Undo. */
export function DeleteDialog({ chat, onClose }: { chat: { id: ChatSummary["id"]; title: string; status?: ChatSummary["status"] } | null; onClose: () => void }) {
  const remove = useDeleteChat();
  const asked = chat?.id;
  const latest = useRef({ chat, remove, onClose });
  latest.current = { chat, remove, onClose };
  useEffect(() => {
    if (!asked) return;
    const { chat: now, remove: run, onClose: close } = latest.current;
    if (now) run(now);
    close();
  }, [asked]);
  return null;
}

/**
 * Perry's desktop app, from anywhere in the dashboard: open or not on the computer Perry runs on. Since one app
 * holds the pet and the Notetaker (#468), it checks in with the pet hidden too, so this names the app: "On" means
 * the app is open. Its menu turns the pet off (the app stays) or opens the app, and leads to the pet's settings.
 * While it is being set up, the step it is on.
 */
function DesktopPet() {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const { isMobile } = useSidebar();
  const pet = useQuery(api.pet.status, { key: dashboardKey });
  const turnOn = useAction(api.pet.turnOn);
  const turnOff = useAction(api.pet.turnOff);
  // It runs as long as setup takes, minutes the first time; the item follows it in pet.status, not in this call.
  const start = (which: typeof turnOn) => void which({ key: dashboardKey }).catch((cause) => toast.error(errorText(cause)));
  const working = pet?.setup?.state === "working";
  const failed = !working && pet?.setup?.state === "failed";
  const state = pet === undefined ? "Checking…" : working ? (pet.setup?.step ?? (pet.setup?.action === "off" ? "Turning the pet off…" : "Getting it ready…"))
    : pet.running ? "Open on your desktop" : failed ? "Couldn't open it" : "Not open";
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger render={<SidebarMenuButton className="data-popup-open:bg-sidebar-accent" tooltip={`Desktop app · ${state}`} />}>
            <PerryHead size="xs" dim={!pet?.running && !working} className="size-4 shrink-0" />
            <span className="truncate">Desktop app</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent side={isMobile ? "top" : "right"} align="end" sideOffset={8} className="w-64">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="font-normal">
                <span className="block text-sm font-medium text-foreground">{state}</span>
                {pet && <span className="block text-xs text-pretty text-muted-foreground">
                  {failed ? pet.setup?.error?.split("\n")[0] : pet.running ? `On ${pet.host}` : `It opens on ${pet.host}`}
                </span>}
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {pet?.running
              ? <DropdownMenuItem disabled={working} onClick={() => start(turnOff)}><PowerOffIcon />Turn the pet off</DropdownMenuItem>
              : <DropdownMenuItem disabled={working || pet === undefined} onClick={() => start(turnOn)}><PowerIcon />{failed ? "Try again" : "Open the desktop app"}</DropdownMenuItem>}
            <DropdownMenuItem onClick={() => router.push("/settings/desktop-pet")}><SettingsIcon />Pet settings</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* In words, like a chat's label: what it is doing at a glance, the full sentence on hover and in its menu. */}
        {pet !== undefined && (
          <SidebarMenuBadge role="img" aria-label={state} data-pet-state={working ? "working" : pet.running ? "on" : failed ? "failed" : "off"}
            className={cn("gap-1 font-medium", pet.running && !working ? "text-success!" : failed ? "text-destructive!" : "text-muted-foreground!")}>
            {working ? <><Spinner className="size-3" />{pet.setup?.action === "off" ? "Stopping" : "Starting"}</>
              : pet.running ? "On" : failed ? "Failed" : "Off"}
          </SidebarMenuBadge>
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

type SignedIn = { kind: EngineKind; label: string; account?: string };

/**
 * The engines signed in on a computer that is online, the owner's default
 * first, each with the account it uses as its maker names it: "ChatGPT Plus".
 */
function useSignedIn(): SignedIn[] | undefined {
  const { dashboardKey } = useSession();
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const preferred = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  return useMemo(() => {
    if (!computers) return undefined;
    const found = new Map<EngineKind, SignedIn>();
    for (const computer of computers.filter((item) => item.online)) {
      for (const engine of computer.engines) {
        if (!engine.signedIn || found.has(engine.kind)) continue;
        const plan = engine.auth.plan ? `${engine.auth.plan[0].toUpperCase()}${engine.auth.plan.slice(1)}` : "";
        found.set(engine.kind, { kind: engine.kind, label: engine.label, account: [engine.auth.label, plan].filter(Boolean).join(" ") || undefined });
      }
    }
    return [...found.values()].sort((a, b) => Number(b.kind === preferred) - Number(a.kind === preferred));
  }, [computers, preferred]);
}

/** Where Usage lives: with the engines, in Settings (it has no page of its own to mark as open). */
const USAGE_HREF = "/settings/engines?find=Engines";

/** Perry's own destinations, one click from the footer; the avatar's menu carries them when the sidebar is folded to icons. */
const FOOTER_LINKS = [
  { id: "settings", label: "Settings", href: "/settings/general", icon: SettingsIcon, on: (path: string) => path.startsWith("/settings"), hook: "data-you-settings" },
  { id: "brain", label: "Brain", href: "/brain", icon: BrainIcon, on: (path: string) => path.startsWith("/brain"), hook: "data-you-brain" },
  { id: "apps", label: "Apps & skills", href: "/apps/connectors", icon: BlocksIcon, on: (path: string) => path.startsWith("/apps"), hook: "data-you-apps" },
  { id: "usage", label: "Usage", href: USAGE_HREF, icon: GaugeIcon, on: () => false, hook: "data-you-usage" },
] as const;

/**
 * The footer is one row, as T3 Code's is: the owner's avatar (it opens the account menu), Perry's destinations as
 * quiet icons, and the update control at the far right. Folded to icons there is no room for the row, so the
 * destinations move into the avatar's menu and the update control stacks above it, so the avatar keeps its place at the bottom.
 */
function AccountMenu() {
  const { dashboardKey, lock } = useSession();
  const router = useRouter();
  const pathname = usePathname()!;
  const { theme, setTheme } = useTheme();
  const { isMobile, setOpenMobile } = useSidebar();
  const folded = useSidebarFolded();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const engines = useSignedIn();
  const { paused } = usePause();
  const name = status?.displayName ?? "You";
  const pairing = Boolean(status?.telegramConfigured && !status.claimed);
  const first = engines?.[0];
  const line = status === undefined || engines === undefined ? " " : paused ? "Perry is paused" : pairing ? "Telegram not paired"
    : first ? (first.account ? `${first.account} · ${first.label}` : first.label) : "No engine signed in";
  const go = (href: string) => router.push(href);
  // The menu keeps the layout it opened in, through its fade-out too: opening it moves focus off the sidebar, which ends a peek and would change its items under the pointer.
  const [openedFolded, setOpenedFolded] = useState<boolean | null>(null);
  const menuFolded = openedFolded ?? folded;

  return (
    <SidebarMenu>
      <SidebarMenuItem className="flex min-h-8 items-center gap-0.5 group-data-[collapsible=icon]:flex-col-reverse group-data-[collapsible=icon]:gap-1 group-data-peek:flex-row" data-account-row>
        <DropdownMenu onOpenChange={(open) => { if (open) setOpenedFolded(folded); }}>
          <Tooltip>
            <TooltipTrigger render={<DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Account options" data-account-menu
              className="shrink-0 touch-manipulation rounded-full data-popup-open:bg-sidebar-accent max-md:size-9 pointer-coarse:min-w-0!" />} />}>
              <Avatar size="sm" aria-hidden className="size-7 after:hidden"><AvatarFallback className="bg-sidebar-primary text-xs font-medium text-sidebar-primary-foreground">{name.charAt(0).toUpperCase()}</AvatarFallback></Avatar>
            </TooltipTrigger>
            <TooltipContent side={folded ? "right" : "top"}>{name}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent side={isMobile ? "top" : "right"} align="end" sideOffset={8} className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="grid font-normal">
                <span className="truncate text-sm font-medium text-foreground">{name}</span>
                <span className="truncate text-xs text-muted-foreground">{line}</span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {menuFolded && <>
              {FOOTER_LINKS.map(({ id, label, href, icon: Icon, hook }) => (
                <DropdownMenuItem key={id} onClick={() => go(href)} {...{ [hook]: "" }}><Icon />{label}</DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </>}
            <DropdownMenuItem onClick={() => go("/year")}><BookHeartIcon />A year with Perry</DropdownMenuItem>
            <PauseMenuItem />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><SunMoonIcon />Theme</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={(value) => setTheme(value as string)}>
                  <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onClick={() => window.open("https://github.com/TheM1N9/perry/issues/new", "_blank", "noopener,noreferrer")}><LifeBuoyIcon />Report a problem</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={lock}><LockIcon />Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {!folded && FOOTER_LINKS.map(({ id, label, href, icon: Icon, on, hook }) => {
          const active = on(pathname);
          return (
            <Tooltip key={id}>
              <TooltipTrigger render={<SidebarMenuButton size="icon" isActive={active} aria-label={label} aria-current={active ? "page" : undefined}
                render={<WarmLink href={href} onClick={() => setOpenMobile(false)} />} className="shrink-0 touch-manipulation text-muted-foreground pointer-coarse:min-w-0! data-active:text-sidebar-accent-foreground" {...{ [hook]: "" }} />}>
                <Icon />
              </TooltipTrigger>
              <TooltipContent side="top">{label}</TooltipContent>
            </Tooltip>
          );
        })}
        <UpdateControl className="ml-auto pointer-coarse:min-w-0! group-data-[collapsible=icon]:ml-0 group-data-peek:ml-auto" />
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
