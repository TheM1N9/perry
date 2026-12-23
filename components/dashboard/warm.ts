"use client";

import type { BackendClient } from "@/client/backend";
import { LIBRARY_PAGE } from "@/convex/lib/library";

/** The first reads the destination subscribes to. The normal live query client owns all answers. */
const SCREENS: Record<string, string[]> = {
  "/": ["dashboard:getStatus", "dashboard:listChats"],
  "/chat": ["dashboard:getStatus", "dashboard:getDefaultAccess", "dashboard:getLastPicks", "dashboard:getDefaultEngine"],
  "/board": ["board:get", "dashboard:getInbox"],
  "/todos": ["todos:board"],
  "/live": ["notes:listLive"],
  "/meetings": ["meetings:list", "meetings:recommendations"],
  "/brain": ["notes:list", "memories:embedProgress", "compaction:list", "pages:memoryPages", "pages:pinnedUsage"],
  "/apps/connectors": ["dashboard:getKeys"],
  "/settings/general": ["dashboard:getPersona", "archive:getSetting"],
  "/settings/engines": ["engines:list", "dashboard:getDefaultEngine", "dashboard:getGuestEngine", "usage:overview"],
  "/settings/devices": ["devices:list", "dashboard:getCompute", "sync:status"],
  "/settings/people": ["contacts:listForDashboard", "contacts:othersForDashboard"],
  "/settings/meetings": ["meetings:settings", "meetings:templates"],
  "/settings/chats": ["settle:getRetention"],
  "/settings/notifications": ["dashboard:getManners"],
  "/settings/activity": ["dashboard:listActivitySessions", "dashboard:listRuns"],
  "/settings/access": ["dashboard:getDefaultAccess", "screen:getCountdown", "dashboard:getCompute", "approvals:rules", "approvals:recent"],
  "/settings/desktop-pet": ["screen:getSetting"],
};
const DETAILS: Record<string, string> = {
  "/brain": "notes:get",
  "/projects": "projects:get",
  "/meetings": "meetings:get",
  "/library": "library:get",
  "/settings/people": "contacts:personForDashboard",
};

/** One intended destination per dashboard. A different target, lock or unmount releases it immediately. */
let held: { path: string; stops: Array<() => void>; timer: ReturnType<typeof setTimeout> } | undefined;
let dashboard: { client: BackendClient; key: string } | undefined;

/** Only an unlocked dashboard can start reads from the router hook. */
export function startNavigation(client: BackendClient, key: string) {
  dashboard = { client, key };
  // NavigationReads starts a direct chat after the first event stream connects,
  // since the start of a stream discards any unseen data from before it opened.
  if (!location.search && !location.pathname.startsWith("/chat/")) warmScreen(client, key, location.pathname);
  return () => {
    dashboard = undefined;
    releaseScreen();
  };
}

export function warmNavigation(href: string) {
  if (!dashboard) return;
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin) return;
  if (!url.pathname.startsWith("/chat/")) dashboard.client.releaseChatHold();
  if (url.search) return;
  warmScreen(dashboard.client, dashboard.key, url.pathname, true);
}

export function warmScreen(client: BackendClient, key: string, href: string, navigating = false) {
  const path = href.split(/[?#]/)[0];
  if (held?.path === path) {
    // A click after a long hover still needs the hold through the route transition.
    clearTimeout(held.timer);
    held.timer = setTimeout(releaseScreen, 5000);
    return;
  }
  releaseScreen();
  const slash = path.lastIndexOf("/");
  const parent = path.slice(0, slash);
  const id = path.slice(slash + 1);
  if (parent === "/chat") {
    client.prefetchChat(key, id, navigating);
    return;
  }
  const queries: Array<[string, Record<string, unknown>]> = (SCREENS[path] ?? []).map((name) => [name, { key }]);
  // Wait for actual navigation before asking for login metadata or contacts.
  if (navigating && path === "/settings/logins") queries.push(["dashboard:getVault", { key }]);
  if (navigating && path === "/settings/people") queries.push(["people:list", { key, search: "", limit: 50 }]);
  if (navigating && parent === "/settings/people" && id) queries.push(["people:get", { key, id }]);
  if (path === "/library") queries.push(["library:list", { key, limit: LIBRARY_PAGE }]);
  if (path === "/brain") queries.push(["dashboard:listMemories", { key, query: "" }]);
  if (DETAILS[parent]) queries.push([DETAILS[parent], { key, id }]);
  if (parent === "/projects") queries.push(["notes:list", { key, projectId: id }], ["pages:memoryPages", { key }]);
  if (!queries.length) return;
  // A speculative failure must not take the destination to its error boundary on a later click.
  const stops = queries.map(([name, args]) => client.subscribe(name, args, () => {
    if (held?.path === path && client.snapshot(name, args).error) releaseScreen();
  }, { background: true }));
  held = { path, stops, timer: setTimeout(releaseScreen, 5000) };
}

export function releaseScreen() {
  if (!held) return;
  clearTimeout(held.timer);
  for (const stop of held.stops) stop();
  held = undefined;
}
