"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useConvex } from "@/client/react";
import { useDashboardKey } from "@/lib/session";
import { warmScreen } from "./warm";

/**
 * The dashboard's CSP nonce makes even its static-looking routes dynamic. Ask Next for the full
 * route alongside its data, but only for a link the reader is about to open, never a whole list.
 */
export function WarmLink({ href, onPointerEnter, onPointerLeave, onFocus, onBlur, onPointerDown, onNavigate, ...props }: ComponentProps<typeof Link> & { href: string }) {
  const client = useConvex();
  const key = useDashboardKey();
  const [intent, setIntent] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), [href, client, key]);
  const start = () => {
    window.clearTimeout(timer.current);
    setIntent(true);
    warmScreen(client, key, href);
  };
  const hover = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(start, href.startsWith("/chat/") ? 140 : 60);
  };
  const stop = () => { window.clearTimeout(timer.current); setIntent(false); };
  return <Link {...props} href={href} prefetch={intent}
    onPointerEnter={(event) => { onPointerEnter?.(event); if (event.pointerType !== "touch") hover(); }}
    onPointerLeave={(event) => { onPointerLeave?.(event); stop(); }}
    onFocus={(event) => { onFocus?.(event); if (!intent) hover(); }}
    onBlur={(event) => { onBlur?.(event); stop(); }}
    onPointerDown={(event) => { onPointerDown?.(event); if (event.button === 0 && event.pointerType !== "touch" && !intent) start(); }}
    onNavigate={(event) => { onNavigate?.(event); warmScreen(client, key, href); stop(); }} />;
}
