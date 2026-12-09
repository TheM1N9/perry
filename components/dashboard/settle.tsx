"use client";

import { usePathname, useRouter } from "next/navigation";
import { CheckCircle2Icon, ChevronRightIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { ChatSummary } from "@/convex/dashboard";
import { matches } from "@/convex/lib/shortcuts";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { deletesIn, deletesInShort, whyNotSettle } from "@/lib/settled";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Settled chats in the dashboard (convex/settle.ts), after T3 Code's: Settle on a chat's row and in its header
 * (⌘⇧S / Ctrl+Shift+S settles the open chat and goes to the next, or brings a settled one back), Undo in the toast
 * instead of a confirmation, and a folded Settled section under the chats.
 */

/** Settled rows shown before "Show more", as T3's shelf pages them. */
const SETTLED_PAGE = 25;
const OPEN_KEY = "perry.settled.open";

export { deletesIn, deletesInShort, whyNotSettle };

/** May settle by itself after days idle, so the owner can keep it from doing so (convex/settle.ts, automatic). */
export const settlesByItself = (chat: ChatSummary) => chat.channel === "web" && !chat.pinned && !chat.parentConversationId && !chat.isAgent && !chat.jobId && !chat.contact;

type Patch = Partial<Pick<ChatSummary, "settledAt" | "settledBy" | "deletesAt" | "settling" | "autoSettleOff">>;

/** Settle, unsettle and keep from settling, each shown at once in the lists and taken back if Perry refuses. */
export function useSettle() {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const patch = (store: ReturnType<ReturnType<typeof useConvex>["optimisticStore"]>, id: string, change: Patch) => {
    const list = store.getQuery(api.dashboard.listChats, { key: dashboardKey });
    if (list) store.setQuery(api.dashboard.listChats, { key: dashboardKey }, list.map((item) => item.id === id ? { ...item, ...change } : item));
  };
  const settleChat = useMutation(api.settle.settleChat).withOptimisticUpdate((store, args) => patch(store, args.id, { settledAt: Date.now(), settledBy: "owner" }));
  const unsettleChat = useMutation(api.settle.unsettleChat).withOptimisticUpdate((store, args) => patch(store, args.id, { settledAt: undefined, settledBy: undefined, deletesAt: undefined, settling: undefined }));
  const setAutoSettle = useMutation(api.settle.setAutoSettle).withOptimisticUpdate((store, args) => patch(store, args.id, { autoSettleOff: args.enabled ? undefined : true }));

  /** Settle it, with Undo; `advance` (the open chat) goes on to the next open chat, and Undo comes back. */
  const settle = async (chat: Pick<ChatSummary, "id" | "title">, advance = pathname === `/chat/${chat.id}`) => {
    try {
      const done = await settleChat({ key: dashboardKey, id: chat.id, advance });
      // Only while the owner is still on it: they may have opened another chat while this was on its way.
      const stillHere = advance && window.location.pathname === `/chat/${chat.id}`;
      if (stillHere) router.push(done.next ? `/chat/${done.next}` : "/chat");
      // Already settled (another app, an agent): there is nothing of this click's to undo.
      if (done.changed === false) toast.success(`“${chat.title}” was already settled`, { id: `settle-${chat.id}` });
      else toast.success(`Settled “${chat.title}”`, {
        id: `settle-${chat.id}`,
        action: { label: "Undo", onClick: () => void unsettle(chat, { undo: true, reopen: stillHere }) },
      });
    } catch (cause) {
      toast.error(`Couldn't settle it: ${errorText(cause)}`, { id: `settle-${chat.id}` });
    }
  };
  const unsettle = async (chat: Pick<ChatSummary, "id" | "title">, options: { undo?: boolean; reopen?: boolean } = {}) => {
    try {
      await unsettleChat({ key: dashboardKey, id: chat.id, ...(options.undo ? { undo: true } : {}) });
      if (options.reopen) router.push(`/chat/${chat.id}`);
      if (!options.undo) toast.success(`“${chat.title}” is back in your chats`, { id: `settle-${chat.id}` });
    } catch (cause) {
      toast.error(`Couldn't unsettle it: ${errorText(cause)}`, { id: `settle-${chat.id}` });
    }
  };
  const keepOpen = (chat: Pick<ChatSummary, "id" | "autoSettleOff">) => void setAutoSettle({ key: dashboardKey, id: chat.id, enabled: Boolean(chat.autoSettleOff) })
    .then(() => toast.success(chat.autoSettleOff ? "It settles on its own again when idle." : "It won't settle on its own."), (cause) => toast.error(errorText(cause)));
  return { settle, unsettle, keepOpen };
}

/**
 * Settle in the open chat's header, and the keyboard shortcut while a chat is open. Settled, it reads Unsettle.
 * Disabled with the reason while a reply runs or an approval waits.
 */
export function SettleButton({ chat }: { chat: ChatSummary }) {
  const { settle, unsettle } = useSettle();
  const { shortcuts, mac, label } = useShortcuts();
  const settled = chat.settledAt !== undefined;
  const why = settled ? null : whyNotSettle(chat);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || !matches(event, shortcuts.settle, mac)) return;
      event.preventDefault();
      if (settled) void unsettle(chat);
      else if (why) toast.error(`Couldn't settle it: ${why}`, { id: `settle-${chat.id}` });
      else void settle(chat, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const button = (
    <Button variant="ghost" size="sm" className="text-muted-foreground" aria-keyshortcuts={shortcuts.settle.replace("CommandOrControl", mac ? "Meta" : "Control")}
      disabled={Boolean(why)} onClick={() => void (settled ? unsettle(chat) : settle(chat, true))} data-settle-button>
      {settled ? <RotateCcwIcon /> : <CheckCircle2Icon />}{settled ? "Unsettle" : "Settle"}
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger render={why ? <span tabIndex={0} /> : button}>{why ? button : null}</TooltipTrigger>
      <TooltipContent>{why ?? `${settled ? "Unsettle" : "Settle and open the next chat"} · ${label("settle")}`}</TooltipContent>
    </Tooltip>
  );
}

/** Above a settled chat's messages: since when, when it goes, and the way back (T3's thread status line). */
export function SettledNotice({ chat }: { chat: ChatSummary }) {
  const { unsettle } = useSettle();
  if (chat.settledAt === undefined) return null;
  const by = chat.settledBy === "agent" ? " by Perry" : chat.settledBy === "auto" ? " after sitting idle" : "";
  return (
    <div role="status" className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 px-3 py-2 text-sm text-muted-foreground" data-settled-notice>
      <CheckCircle2Icon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        Settled{by} {new Date(chat.settledAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
        {chat.deletesAt !== undefined && <> · {deletesIn(chat.deletesAt)}</>}
      </span>
      <Button variant="outline" size="sm" onClick={() => void unsettle(chat)}>Unsettle</Button>
    </div>
  );
}

/**
 * The Settled section under the chats, folded until opened (and opened while one of its chats is), newest settled
 * first, a page at a time. `row` draws each like any other chat, with its own Unsettle.
 */
export function SettledChats({ chats, row }: { chats: ChatSummary[]; row: (chat: ChatSummary) => ReactNode }) {
  const pathname = usePathname();
  const here = chats.some((chat) => pathname === `/chat/${chat.id}`);
  const [open, setOpenState] = useState(false);
  const [shown, setShown] = useState(SETTLED_PAGE);
  useEffect(() => {
    try { if (window.localStorage.getItem(OPEN_KEY) === "1") setOpenState(true); } catch { /* folded by default when storage is unavailable */ }
  }, []);
  // The open chat's row shows, even when it is further down than the rows shown so far.
  const at = chats.length > SETTLED_PAGE ? [...chats].sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0)).findIndex((chat) => pathname === `/chat/${chat.id}`) : -1;
  useEffect(() => { if (here) setOpenState(true); }, [here]);
  useEffect(() => { if (at >= 0) setShown((current) => Math.max(current, Math.ceil((at + 1) / SETTLED_PAGE) * SETTLED_PAGE)); }, [at]);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    try { window.localStorage.setItem(OPEN_KEY, next ? "1" : "0"); } catch { /* only remembered while storage works */ }
  };
  if (chats.length === 0) return null;
  const sorted = [...chats].sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
  return (
    <SidebarGroup className="group-data-[collapsible=icon]:hidden" data-settled-section>
      <Collapsible open={open} onOpenChange={setOpen}>
        <SidebarGroupLabel render={<CollapsibleTrigger />} className="w-full cursor-pointer gap-1 hover:text-sidebar-foreground">
          <ChevronRightIcon aria-hidden className={cn("transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          Settled
          <span className="ml-auto tabular-nums">{chats.length}</span>
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarMenu aria-label="Settled chats">{sorted.slice(0, shown).map(row)}</SidebarMenu>
          {sorted.length > shown && (
            <Button variant="link" size="sm" className="h-auto px-2 py-1 text-sidebar-foreground/70" onClick={() => setShown(shown + SETTLED_PAGE)}>
              Show {Math.min(SETTLED_PAGE, sorted.length - shown)} more
            </Button>
          )}
        </CollapsibleContent>
      </Collapsible>
    </SidebarGroup>
  );
}
