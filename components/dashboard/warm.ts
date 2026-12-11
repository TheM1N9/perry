"use client";

import type { BackendClient } from "@/client/backend";

/*
 * Prefetch on intent for the sidebar's screens: a pointer resting on Board, To-dos, Riff, Meetings, Library, Brain
 * or Apps & skills, or focus or a press on it, starts that screen's main queries, so a click finds them loaded. They are held
 * a little while (HOLD_MS), then let go like any query nobody shows; a pointer only passing over (under
 * INTENT_MS) starts nothing.
 */

const INTENT_MS = 60;
const HOLD_MS = 10_000;

/** Each screen's first queries, by the name and arguments the screen itself asks with, so they are the same ones. */
const SCREENS: Record<string, (key: string) => Array<[string, Record<string, unknown>]>> = {
  "/board": (key) => [["board:get", { key }], ["dashboard:getInbox", { key }]],
  "/todos": (key) => [["todos:board", { key }]],
  "/live": (key) => [["notes:listLive", { key }]],
  "/meetings": (key) => [["meetings:list", { key }]],
  "/library": (key) => [["library:list", { key }]],
  // Brain asks these together, then its memories: all of them, so a click finds none still to come.
  "/brain": (key) => [["notes:list", { key }], ["memories:embedProgress", { key }], ["compaction:list", { key }], ["pages:memoryPages", { key }],
    ["pages:pinnedUsage", { key }], ["dashboard:listMemories", { key, query: "" }]],
  // Apps & skills waits for the keys before it asks Composio (screens/apps.tsx).
  "/apps/connectors": (key) => [["dashboard:getKeys", { key }]],
};

type Held = { stops: Array<() => void>; timer: ReturnType<typeof setTimeout> };
/** What is held now, by screen; an entry leaves when its hold ends, so this never holds more than seven. */
const held = new Map<string, Held>();

/** Start loading `href`'s screen if it is one of these; returns what cancels a start that has not happened yet. */
export function warmScreen(client: BackendClient, key: string, href: string): () => void {
  const queries = SCREENS[href];
  if (!queries) return () => {};
  const start = setTimeout(() => {
    const now = held.get(href);
    if (now) { clearTimeout(now.timer); now.timer = setTimeout(() => release(href), HOLD_MS); return; }
    const stops = queries(key).map(([name, args]) => client.subscribe(name, args, () => {}));
    held.set(href, { stops, timer: setTimeout(() => release(href), HOLD_MS) });
  }, INTENT_MS);
  return () => clearTimeout(start);
}

function release(href: string) {
  const now = held.get(href);
  if (!now) return;
  held.delete(href);
  clearTimeout(now.timer);
  for (const stop of now.stops) stop();
}

/** Let everything go: on sign-out, so nothing keeps asking with a key that no longer works. */
export function releaseAll() {
  for (const href of [...held.keys()]) release(href);
}
