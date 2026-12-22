"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useConnection } from "@/client/react";
import { Spinner } from "@/components/ui/spinner";
import { timeOf } from "@/lib/format";
import { useUpdateRestarting } from "./update-run";

/** A blink of the connection says nothing; this long out of reach is worth a line. */
const QUIET_MS = 4_000;

/**
 * Perry's server out of reach, said in plain words at the foot of a screen: what is shown is what Perry had when the
 * connection dropped, and it catches up by itself. The chat view says this its own way, so there it shows no
 * line (`banner={false}`) but still keeps the page.
 *
 * Keeping the page: a link followed while the server is gone makes Next fall back to loading the whole address,
 * and the browser's own offline page replaces everything Perry had shown. So while offline, a click on one of
 * Perry's links stays put and says why.
 */
export function OfflineNotice({ banner = true }: { banner?: boolean }) {
  const connection = useConnection();
  const updating = useUpdateRestarting();
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (connection === "connected") { setSince(null); return; }
    const dropped = Date.now();
    const timer = window.setTimeout(() => setSince(dropped), QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [connection]);

  const offline = since !== null;
  useEffect(() => {
    if (!offline) return;
    const stay = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const to = new URL(link.href, location.href);
      if (to.origin !== location.origin || to.pathname.startsWith("/api/")) return;
      if (to.pathname === location.pathname && to.search === location.search) return;
      // Before React's own listener on the app root, so Next's Link never starts the navigation.
      event.preventDefault();
      event.stopPropagation();
      toast(updating ? "Updating Perry…" : "Perry is offline", { id: "offline-link", description: updating ? "This opens once Perry is back." : "This opens once Perry is back. What's on screen stays." });
    };
    document.addEventListener("click", stay, true);
    return () => document.removeEventListener("click", stay, true);
  }, [offline, updating]);

  if (!offline || !banner) return null;
  // Perry restarting to update is not an outage: say what is happening, and that the page reloads by itself.
  const line = "sticky bottom-0 z-10 mt-auto flex items-center justify-center gap-2 border-t bg-background/95 px-4 py-2 text-center text-xs text-pretty text-muted-foreground";
  if (updating) return (
    <div role="status" data-update-restarting className={line}>
      <Spinner aria-hidden className="size-3 shrink-0" />
      <span><span className="font-medium text-foreground">Updating Perry…</span> He’ll be back in a few minutes, and this page reloads by itself.</span>
    </div>
  );
  return (
    <div role="status" data-offline-notice className={line}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span><span className="font-medium text-foreground">Offline.</span> Showing what Perry had at {timeOf(since)}. It catches up when Perry is back.</span>
    </div>
  );
}
