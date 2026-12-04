"use client";

import { WifiOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useConnection } from "@/client/react";
import { timeOf } from "@/lib/format";

/** A blink of the connection says nothing; this long out of reach is worth a line. */
const QUIET_MS = 4_000;

/**
 * Perry's server out of reach, said in plain words above a screen: what is shown is what Perry had when the
 * connection dropped, and it catches up by itself. The chat view says this its own way, so it is left out there.
 */
export function OfflineNotice() {
  const connection = useConnection();
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (connection === "connected") { setSince(null); return; }
    const dropped = Date.now();
    const timer = window.setTimeout(() => setSince(dropped), QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [connection]);
  if (since === null) return null;
  return (
    <div role="status" data-offline-notice className="sticky top-0 z-10 flex items-center gap-2 border-b bg-warning-soft px-4 py-2 text-sm text-warning">
      <WifiOffIcon aria-hidden className="size-4 shrink-0" />
      <span>Offline — showing what Perry had at {timeOf(since)}. It catches up when Perry is back.</span>
    </div>
  );
}
