"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useConnection, useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { matches } from "@/convex/lib/shortcuts";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { ACTIVE_CHAT, DEVICE_REMOVED, endSession, KEY_STORAGE, SESSION_KEY, SessionContext, sessionState, startSession, useSession, type Session, type SessionDevice } from "@/lib/session";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "./app-sidebar";
import { ChatsAnnouncer } from "./chat-announcer";
import { CommandPalette, PaletteContext } from "./command-palette";
import { OfflineNotice } from "./offline-notice";
import { Notices } from "./notices";
import { WhileAway } from "./while-away";
import { noteVisit } from "./recent";
import { releaseScreen, startNavigation } from "./warm";
import { navigationKey } from "./shortcuts-nav";
import { Gate } from "./gate";
import { PageErrorBoundary } from "./page-error";
import { trackDashboardEvent } from "@/lib/analytics";

/** How long a hidden tab waits before claiming a page the pet asked for, so a tab in view gets it first. */
const HIDDEN_TAB_WAITS_MS = 120;
const DESK_EVERY_MS = 30_000;

/** While Perry's server can't be reached as the page opens (it is restarting, say), how often it is asked again. */
const SESSION_RETRY_MS = 2000;

/**
 * Every page but the gate: this browser's session, the sidebar, and ⌘K. The
 * dashboard key never stays in the page (issue #404): `perry open`'s link and
 * the unlock form hand it to the server once, for an HttpOnly cookie, and calls
 * pass SESSION_KEY in its place. Whether there is a session is asked after
 * mount, so the first paint is blank rather than briefly the wrong screen.
 */
export function DashboardShell({ children }: { children: ReactNode }) {
  const client = useConvex();
  /**
   * null until asked. A paired phone's or desktop app's session names its device; `ended` says why such a session
   * is over: the device was removed, or it signed out here.
   */
  const [state, setState] = useState<{ unlocked: boolean; device?: SessionDevice; ended?: "removed" | "signed-out" } | null>(null);

  const open = useCallback((now: Awaited<ReturnType<typeof sessionState>>, removed = false) => {
    setState({ unlocked: now.unlocked, ...(now.device ? { device: now.device } : {}), ...(!now.unlocked && (removed || now.removed) ? { ended: "removed" as const } : {}) });
  }, []);

  useEffect(() => {
    client.clearChatCache();
    let live = true;
    let retry: number | undefined;
    // `perry open` passes the key in the fragment, which never reaches a server, as the phone and desktop apps pass
    // a device's own key (E55). It leaves the address at once, before the server is even asked, so no failure
    // leaves it in the address bar or the history. A key an older dashboard kept in this browser's storage is moved
    // to a session the same way, and removed.
    const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("key");
    if (fromLink) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(KEY_STORAGE); } catch { /* storage blocked (a private window, site data off): no old key to move */ }
    let removed = false;
    const check = async () => {
      try {
        let ok = false;
        if (fromLink) {
          const result = await startSession(fromLink);
          ok = result === "ok";
          removed = result === "removed";
          if (result === "wrong" && live) toast.error("That link's key doesn't match this Perry. Unlock with the current key.");
        }
        if (stored) {
          const result = ok ? "ok" : await startSession(stored);
          ok ||= result === "ok";
          removed ||= result === "removed";
          // Kept only when the server could not say whether it is right; a wrong one is no use either.
          if (result === "ok" || result === "wrong" || result === "removed") { try { window.localStorage.removeItem(KEY_STORAGE); } catch { /* storage blocked: nothing was kept there to remove */ } }
        }
        // Asked even after a key was taken: a device's session says which device it is.
        const now = await sessionState();
        if (!live) return;
        if (now.unlocked && fromLink) trackDashboardEvent("Dashboard unlocked");
        open(now, removed);
      } catch {
        if (live) retry = window.setTimeout(() => void check(), SESSION_RETRY_MS);
      }
    };
    void check();
    // Both a new chat and a restored one need the editor. Load public code during
    // the key exchange, leaving all private reads until the cookie is verified.
    if (window.location.pathname === "/") {
      try {
        if (fromLink || stored || window.localStorage.getItem(ACTIVE_CHAT)) void import("./chat/chat-screen").catch(() => {});
      } catch { /* Storage is blocked. The destination still loads normally. */ }
    }
    return () => { live = false; window.clearTimeout(retry); releaseScreen(); client.clearChatCache(); };
  }, [client, open]);

  // Asking which session the key the owner just typed opened (onUnlock below), again until the server answers.
  const confirming = useRef<{ timer?: number } | null>(null);
  useEffect(() => () => {
    window.clearTimeout(confirming.current?.timer);
    confirming.current = null;
  }, []);

  const lock = useCallback(() => {
    client.clearChatCache();
    releaseScreen();
    trackDashboardEvent("Dashboard locked");
    // A device signed out here is told how to come back, never offered the owner's unlock form (E78).
    setState((now) => ({ unlocked: false, ...(now?.device ? { ended: "signed-out" as const } : {}) }));
    void endSession().catch(() => toast.error("This tab is signed out, but Perry's server could not end this browser's session. Sign out again, or clear this site's cookies before sharing this browser."));
  }, [client]);
  const device = state?.device;
  const session = useMemo<Session | null>(() => state?.unlocked ? { dashboardKey: SESSION_KEY, lock, ...(device ? { device } : {}) } : null, [state?.unlocked, device, lock]);

  if (state === null) return null;
  // A removed phone or desktop app is told so, never offered the owner's unlock form (E6, E78).
  if (!session && state.ended) return <DeviceEnded why={state.ended} />;
  if (!session) {
    return <Gate onUnlock={() => {
      client.clearChatCache();
      trackDashboardEvent("Dashboard unlocked");
      // A paired device's own key typed here is a device session too: asked which, as on load. Until the server
      // answers, the form stays: a device is never shown the owner's controls, nor a removed one the dashboard.
      window.clearTimeout(confirming.current?.timer);
      const attempt: { timer?: number } = {};
      confirming.current = attempt;
      const confirm = () => {
        void sessionState().then(
          (now) => { if (confirming.current === attempt) open(now); },
          () => { if (confirming.current === attempt) attempt.timer = window.setTimeout(confirm, SESSION_RETRY_MS); },
        );
      };
      confirm();
    }} />;
  }
  return (
    <SessionContext.Provider value={session}>
      <PageErrorBoundary onLock={lock} wholeDashboard>
        <Unlocked>{children}</Unlocked>
      </PageErrorBoundary>
    </SessionContext.Provider>
  );
}

/** A paired phone's or desktop app's dashboard view that ended: its device removed in Settings → Devices, or signed out here. */
function DeviceEnded({ why }: { why: "removed" | "signed-out" }) {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-xl place-items-center px-6 py-16" role="alert" data-device-refused={why}>
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{why === "removed" ? "This device was removed from Perry" : "Signed out on this device"}</h1>
        <p className="mt-2 text-md text-pretty text-muted-foreground">
          {why === "removed" ? DEVICE_REMOVED.replace(/^This device was removed from Perry\. /, "") : "Reload the dashboard in the Perry app to sign in again."}
        </p>
      </div>
    </main>
  );
}

// Subscribe in the same effect pass as the destination, before the sidebar. Starting
// before React commits lets the event stream invalidate an unmounted page's reads.
function NavigationReads() {
  const client = useConvex();
  const { dashboardKey } = useSession();
  const connection = useConnection();
  useEffect(() => startNavigation(client, dashboardKey), [client, dashboardKey]);
  useEffect(() => {
    if (connection !== "connected") return;
    const id = location.pathname.match(/^\/chat\/([^/]+)$/)?.[1];
    if (id && !client.snapshot("dashboard:getChat", { key: dashboardKey, id }).loaded) {
      client.prefetchChat(dashboardKey, id, true);
    }
  }, [client, dashboardKey, connection]);
  return null;
}

function Unlocked({ children }: { children: ReactNode }) {
  const pathname = usePathname()!;
  const router = useRouter();
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Scheduled jobs run in the owner's timezone, which only the browser knows.
  const setTimezone = useMutation(api.jobs.setTimezone);
  const { dashboardKey, lock } = useSession();
  useEffect(() => {
    void setTimezone({ key: dashboardKey, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => {});
  }, [dashboardKey, setTimezone]);

  // That someone is here, so nothing is pushed to their phone meanwhile (convex/push.ts): said at their first
  // move, then at most every half minute while they go on.
  const active = useMutation(api.push.active);
  useEffect(() => {
    let said = 0;
    const moved = () => {
      if (document.visibilityState !== "visible" || Date.now() - said < DESK_EVERY_MS) return;
      said = Date.now();
      void active({ key: dashboardKey }).catch(() => {});
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
    for (const name of events) window.addEventListener(name, moved, { passive: true });
    return () => { for (const name of events) window.removeEventListener(name, moved); };
  }, [dashboardKey, active]);

  // The chat screen's code, once this page is idle: without it the first chat opened in a tab waits for it after the click.
  useEffect(() => {
    const load = () => void import("./chat/chat-screen").catch(() => {});
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(load, { timeout: 5000 });
      return () => cancelIdleCallback(id);
    }
    const timer = window.setTimeout(load, 2000);
    return () => window.clearTimeout(timer);
  }, []);

  // Search and New chat, on the keys chosen in Settings (⌘K and ⌘⇧O unless changed; ⌘N belongs to the browser);
  // Alt+↑/↓ for the chat above or below, ⌘Z for the last delete (shortcuts-nav.ts).
  const { shortcuts, mac } = useShortcuts();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (matches(event, shortcuts.palette, mac)) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (matches(event, shortcuts.newChat, mac)) {
        event.preventDefault();
        router.push("/chat");
      } else if (navigationKey(event, router)) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, shortcuts, mac]);

  // An unlocked desktop window takes even a deep link without another key exchange.
  useEffect(() => {
    if (!document.documentElement.hasAttribute("data-desktop-app")) return;
    const navigate = (event: Event) => {
      const path = (event as CustomEvent).detail;
      if (typeof path !== "string" || !/^\/(?![/\\])/.test(path) || new URL(path, location.href).origin !== location.origin) return;
      router.push(path);
      event.preventDefault();
    };
    window.addEventListener("perry:navigate", navigate);
    return () => window.removeEventListener("perry:navigate", navigate);
  }, [router]);

  // A page the desktop pet asked for (convex/pet.ts) opens here rather than in a new tab, in whichever open tab claims it first.
  // One the owner can see claims at once; a hidden one waits a moment, so it only wins when no tab is in view.
  const openRequest = useQuery(api.pet.openRequest, { key: dashboardKey });
  const client = useConvex();
  const request = openRequest && !openRequest.claimed ? openRequest.request : null;
  const requestPath = openRequest?.path;
  useEffect(() => {
    if (!request || !requestPath) return;
    const timer = window.setTimeout(() => {
      void client.mutation(api.pet.claimOpen, { key: dashboardKey, request }, { waitForQueries: false }).then((won) => {
        if (!won) return;
        router.push(requestPath);
        // Browsers mostly ignore this; the tab changes either way, in front or not.
        window.focus();
      }).catch(() => {});
    }, document.visibilityState === "visible" ? 0 : HIDDEN_TAB_WAITS_MS);
    // Claimed by another tab meanwhile: this one stands down.
    return () => window.clearTimeout(timer);
  }, [request, requestPath, dashboardKey, client, router]);

  const palette = useMemo(() => ({ open: () => setPaletteOpen(true) }), []);
  // Where the owner goes, for the palette's Recent group (recent.ts).
  useEffect(() => { noteVisit(pathname); }, [pathname]);

  // The welcome page is full screen, before anything else.
  if (pathname === "/welcome") return children;

  return (
    <PaletteContext.Provider value={palette}>
      {/* Opened on the Board, the sidebar starts as its rail, rather than folding as the page appears (app-sidebar.tsx). */}
      <SidebarProvider defaultOpen={!pathname.startsWith("/board")}>
        <a href="#content" className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-2 focus:ring-ring">
          Skip to content
        </a>
        <NavigationReads />
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <OfflineNotice banner={!pathname.startsWith("/chat")} />
          <WhileAway className="mx-auto mt-3 w-[calc(100%-2rem)] max-w-3xl shrink-0" />
          {pathname !== "/" && <Notices className="mx-auto mt-3 grid w-[calc(100%-2rem)] max-w-3xl shrink-0 gap-2" />}
          <PageErrorBoundary onLock={lock}>{children}</PageErrorBoundary>
        </SidebarInset>
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
        <ChatsAnnouncer openId={pathname.match(/^\/chat\/([^/]+)/)?.[1] ?? null} quiet={pathname.startsWith("/board")} />
      </SidebarProvider>
    </PaletteContext.Provider>
  );
}
