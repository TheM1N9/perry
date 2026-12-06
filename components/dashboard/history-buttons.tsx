"use client";

import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useIsMac } from "@/hooks/use-shortcuts";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/*
 * Back and forward in the desktop app's title bar, as T3 Code's app has them beside its name: the page's own history
 * (the Navigation API, Chromium's, which the app runs), so only Perry's pages, never the app's screen before them.
 * Shown only in the app (`html[data-desktop-app]`, app/globals.css), whose preload also gives them their keys and
 * the mouse's buttons (pet/desktop/preload.cjs). A browser has its own.
 */

type Direction = "back" | "forward";
type Traversal = { committed: Promise<unknown>; finished: Promise<unknown> };
type History = {
  canGoBack: boolean;
  canGoForward: boolean;
  back(): Traversal;
  forward(): Traversal;
  addEventListener(type: "currententrychange", listener: () => void): void;
  removeEventListener(type: "currententrychange", listener: () => void): void;
};

const history = () => (window as unknown as { navigation?: History }).navigation;

function subscribe(onChange: () => void) {
  const nav = history();
  nav?.addEventListener("currententrychange", onChange);
  return () => nav?.removeEventListener("currententrychange", onChange);
}

const canGo = (direction: Direction) => {
  const nav = history();
  return Boolean(nav && (direction === "back" ? nav.canGoBack : nav.canGoForward));
};

function go(direction: Direction) {
  const nav = history();
  if (!nav || !canGo(direction)) return;
  const { committed, finished } = direction === "back" ? nav.back() : nav.forward();
  // Given up for a newer navigation: nothing to say.
  committed.catch(() => {});
  finished.catch(() => {});
}

function HistoryButton({ direction, mac }: { direction: Direction; mac: boolean }) {
  const enabled = useSyncExternalStore(subscribe, () => canGo(direction), () => false);
  const label = direction === "back" ? "Back" : "Forward";
  const keys = mac ? (direction === "back" ? "⌘[" : "⌘]") : (direction === "back" ? "Alt+←" : "Alt+→");
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <Tooltip>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={label} aria-keyshortcuts={mac ? (direction === "back" ? "Meta+[" : "Meta+]") : (direction === "back" ? "Alt+ArrowLeft" : "Alt+ArrowRight")} disabled={!enabled} onClick={() => go(direction)} />}>
        <Icon className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label} · {keys}</TooltipContent>
    </Tooltip>
  );
}

export function HistoryButtons() {
  const mac = useIsMac();
  return (
    <div data-history-buttons="" className="shrink-0 items-center">
      <HistoryButton direction="back" mac={mac} />
      <HistoryButton direction="forward" mac={mac} />
    </div>
  );
}
