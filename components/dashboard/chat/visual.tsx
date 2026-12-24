"use client";

import { catchError } from "next/error";
import { MoreHorizontal } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { SayShape as Engine } from "sayshape";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { errorText } from "@/lib/format";
import { visualTitle } from "@/lib/visual";
import type { VisualState } from "./visual-canvas";

type Canvas = typeof import("./visual-canvas").VisualCanvas;
/** Kept once loaded, so a later visual (a finished reply taking its streamed one's place) is drawn in its first paint. */
let loaded: Canvas | null = null;
const load = () => import("./visual-canvas").then((module) => loaded = module.VisualCanvas);

/** How far beyond the screen a visual is kept drawn: one screen either way. */
const AWAY = "100% 0px";

/**
 * A reply's `sayshape` block, drawn (lib/visual.ts): it grows line by line while the reply streams. Its canvas is a few
 * megabytes, so one scrolled well away is let go, its height and what the owner set in it kept, and drawn again on
 * the way back. One that can't be drawn is shown as it was written.
 */
function DrawnVisual({ spec, streaming, fallback }: { spec: string; streaming: boolean; fallback: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const kept = useRef<{ height?: number; state?: VisualState }>({});
  const [Drawing, setDrawing] = useState<Canvas | null>(() => loaded);
  const [failed, setFailed] = useState<string | null>(null);
  const [near, setNear] = useState(streaming);
  const shown = near || streaming;

  useEffect(() => {
    if (Drawing || !shown) return;
    let gone = false;
    load().then((canvas) => { if (!gone) setDrawing(() => canvas); }, () => { if (!gone) setFailed(spec); });
    return () => { gone = true; };
  }, [Drawing, shown, spec]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    if (box.bottom > -window.innerHeight && box.top < 2 * window.innerHeight) setNear(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (!entry.isIntersecting && engine.current) kept.current = { height: element.offsetHeight, state: engine.current.state.snapshot() };
      setNear(entry.isIntersecting);
    }, { rootMargin: AWAY, scrollMargin: AWAY } as IntersectionObserverInit);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const empty = useCallback(() => setFailed(spec), [spec]);
  if (failed === spec) return fallback;

  const save = async () => {
    try {
      const picture = await engine.current?.picture();
      const blob = await new Promise<Blob | null>((resolve) => picture ? picture.toBlob(resolve) : resolve(null));
      if (!blob) throw new Error("There is nothing to save yet.");
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement("a"), { href: url, download: `${visualTitle(spec).replace(/[/\\:*?"<>|]/g, "-")}.png` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { toast.error(`Couldn't save the picture: ${errorText(error)}`); }
  };
  const copy = () => void navigator.clipboard.writeText(engine.current?.copyText() ?? "").then(() => toast.success("Copied"), () => toast.error("Couldn't copy"));

  const ready = shown && Drawing;
  return <figure ref={frame} className="group/visual relative" aria-label={visualTitle(spec)} data-visual={ready ? "drawn" : "waiting"}
    style={ready ? undefined : { height: kept.current.height ?? 160 }}>
    {ready ? <Drawing spec={spec} streaming={streaming} state={kept.current.state} engine={engine} onEmpty={empty} />
      : shown && <p className="text-sm text-muted-foreground" role="status">Drawing…</p>}
    {ready && !streaming && <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={`Actions for ${visualTitle(spec)}`}
        className="mt-1 text-muted-foreground opacity-0 transition-opacity duration-fast group-hover/visual:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100" />}><MoreHorizontal /></DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onClick={() => void save()}>Save picture</DropdownMenuItem>
        <DropdownMenuItem onClick={copy}>Copy as text</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
  </figure>;
}

/** An engine that throws takes only its own block with it. */
export const Visual = catchError(function VisualFailed({ fallback }: { fallback: ReactNode }) { return fallback; });
export { DrawnVisual };
