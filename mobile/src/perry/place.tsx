/**
 * Where the app opens. Back within a quarter of an hour it is where it was, also when the phone closed it meanwhile;
 * after that it opens on New chat, with what was typed there still in it. A link or a notification goes to what it is
 * about instead, and an answer half written stays open.
 */
import { useNavigationContainerRef, usePathname, useRouter } from "expo-router";
import { CommonActions } from "expo-router/react-navigation";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { flushDrafts } from "~/chats/drafts";
import { clearKept, readKeptNow, writeKept } from "~/chats/kept";
import { openNewChat } from "~/chats/picks";
import { opensOnItsOwn, tapPending } from "~/push/device";
import { sentSince } from "./sent";
import { hasUnsent } from "./unsent";

const AWAY_MS = 15 * 60_000;
const KEPT = "place";
type Place = { serverId: string; path: string; at: number };
/** New chat as the app opens on it: without sliding in, and with the keyboard down. */
export const OPENING = "/chat/new?opening=1";
/** Screens to come back to. A sheet isn't one: the screen under it is. */
const SCREENS = /^\/((chat|work|file|meeting)\/([\w:-]|%3A)+(\/transcript)?|settings(\/[a-z]+)?|settled|board|todos|library)?$/i;

export const clearPlace = () => clearKept(KEPT);

type State = { key?: string; index?: number; routes: ReadonlyArray<{ name: string; key?: string; params?: object; state?: unknown }> };
/** The stack of screens over the tabs, in the app's navigation state. */
function pairedStack(state: State | undefined): State | undefined {
  if (!state || state.routes.some((route) => route.name === "(tabs)")) return state;
  for (const route of state.routes) {
    const found = pairedStack(route.state as State | undefined);
    if (found) return found;
  }
  return undefined;
}

export function Place({ serverId }: { serverId: string }) {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const path = usePathname();

  // Once, as the pairing's screens come up: opened by a link or a notification, the app is already on its way there.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (path !== "/" || tapPending() || !opensOnItsOwn()) return;
    const kept = readKeptNow<Place>(KEPT);
    const recent = kept?.serverId === serverId && Date.now() - kept.at < AWAY_MS && SCREENS.test(kept.path);
    const back = recent ? kept.path : "/chat/new";
    if (!recent) openNewChat(serverId);
    if (back === "/chat/new") router.push(OPENING);
    else if (back !== "/") router.navigate(back as never);
  }, [path, router, serverId]);

  const here = useRef(path);
  useEffect(() => {
    if (!SCREENS.test(path)) return;
    here.current = path;
    writeKept(KEPT, { serverId, path, at: Date.now() } satisfies Place);
  }, [path, serverId]);

  useEffect(() => {
    let leftAt: number | null = null;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        leftAt = Date.now();
        writeKept(KEPT, { serverId, path: here.current, at: leftAt } satisfies Place);
        flushDrafts();
        return;
      }
      if (state !== "active" || leftAt === null) return;
      const since = leftAt;
      leftAt = null;
      if (!opensOnItsOwn() || Date.now() - since < AWAY_MS) return;
      openNewChat(serverId);
      if (sentSince(since)) return;
      if (here.current === "/chat/new" || hasUnsent()) return;
      // What was open goes, so days of use don't pile screens up; the tabs stay under New chat for Back.
      const stack = pairedStack(navigation.getRootState() as State | undefined);
      const tabs = stack?.routes.find((route) => route.name === "(tabs)");
      if (!stack?.key || !tabs) return;
      // The whole state, not a part: the router completes nothing but a new screen's key.
      navigation.dispatch({ ...CommonActions.reset({ ...stack, index: 1, routes: [tabs, { name: "chat/[id]", params: { id: "new", opening: "1" } }] } as Parameters<typeof CommonActions.reset>[0]), target: stack.key });
    });
    return () => subscription.remove();
  }, [navigation, serverId]);
  return null;
}
