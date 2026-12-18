"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { originFromOpener } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "./dialog";
import { FilePreview } from "./file-preview";
import { ViewerAction, type MediaViewerProps, type ViewerItem } from "./media-viewer";

type Drag = { id: number; x: number; y: number; lastX: number; lastT: number; dx: number; vx: number; axis: "x" | "y" | null };

/**
 * The media viewer: one file at a time, as large as the screen allows, over a dark backdrop. ← and → (or the arrows,
 * or a swipe on a touch screen) walk the files, Esc or the backdrop closes it, and focus comes back to what opened it.
 * Only the file on screen is mounted, so a video left behind stops. Loaded by media-viewer.tsx on first open.
 */
export function MediaViewerDialog({ items, index, onIndex, onClose, onRetry }: MediaViewerProps) {
  const count = items.length;
  const open = index !== null && count > 0;
  const at = open ? Math.min(Math.max(0, index), count - 1) : 0;
  const current = open ? items[at] : undefined;
  // What was on screen stays there while the viewer fades out.
  const [last, setLast] = useState<ViewerItem | undefined>(undefined);
  if (current && current !== last) setLast(current);
  const item = current ?? last;
  // A swipe starts on a picture, a player or a document card; a PDF or text takes the touch for its own scrolling.
  const swipeable = !item || (item.preview !== "pdf" && item.preview !== "text" && item.preview !== "markdown");
  const [dir, setDir] = useState(0);
  const popup = useRef<HTMLDivElement | null>(null);
  const slide = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const swiped = useRef(false);
  const popupRef = useCallback((node: HTMLDivElement | null) => { popup.current = node; originFromOpener(node); }, []);

  const close = useCallback(() => {
    popup.current?.querySelectorAll<HTMLMediaElement>("video, audio").forEach((media) => media.pause());
    setDir(0);
    onClose();
  }, [onClose]);
  const step = useCallback((by: number) => {
    const next = at + by;
    if (next < 0 || next >= count) return false;
    // An arrow that disappears at the end would take focus with it.
    if ((next === 0 || next === count - 1) && document.activeElement?.closest("[data-viewer-arrow]")) popup.current?.focus();
    setDir(by);
    onIndex(next);
    return true;
  }, [at, count, onIndex]);

  // On the popup: a focused player or slider handles its own arrows first and marks them handled.
  const arrows = (event: { key: string; target: EventTarget | null; defaultPrevented: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; preventDefault: () => void }) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']")) return;
    if (event.key === "ArrowRight" ? step(1) : event.key === "ArrowLeft" ? step(-1) : false) event.preventDefault();
  };
  // And on the document, for a key pressed right after the tap that opened it, before focus has moved into the dialog.
  // Only while open; the listener goes when it closes.
  const outside = useRef(arrows);
  useEffect(() => { outside.current = arrows; });
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.target instanceof Node && popup.current?.contains(event.target))) outside.current(event);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // The pictures either side load ahead, so the next one is there when it is asked for.
  useEffect(() => {
    if (!open) return;
    for (const near of [items[at + 1], items[at - 1]]) {
      if (near?.preview === "image" && !near.unavailable) new Image().src = near.url;
    }
  }, [open, at, items]);

  const settle = () => {
    const node = slide.current;
    if (!node) return;
    node.style.transition = "transform 200ms var(--ease-out)";
    node.style.transform = "";
  };
  // Pinched in (the page's own zoom, on a touch screen): a sideways drag pans the picture, and only a page at its own
  // size swipes. Watched only while open.
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return;
    const onResize = () => setZoomed(viewport.scale > 1.01);
    onResize();
    viewport.addEventListener("resize", onResize);
    return () => viewport.removeEventListener("resize", onResize);
  }, [open]);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // A touch swipe fires no click, so its mark goes with the next touch.
    swiped.current = false;
    if (event.pointerType === "mouse" || count < 2 || !event.isPrimary || zoomed) return;
    // A picture enlarged in place (ctrl and the wheel, a trackpad's pinch) scrolls sideways instead.
    const enlarged = event.target instanceof Element ? event.target.closest("[data-zoomable]") : null;
    if (enlarged && enlarged.scrollWidth > enlarged.clientWidth + 1) return;
    if (event.target instanceof Element && event.target.closest("input, button, a, iframe, [data-controls], [data-text-preview]")) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastT: event.timeStamp, dx: 0, vx: 0, axis: null };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const moving = drag.current;
    if (!moving || moving.id !== event.pointerId) return;
    const dx = event.clientX - moving.x;
    const dy = event.clientY - moving.y;
    if (!moving.axis) {
      if (Math.hypot(dx, dy) < 8) return;
      moving.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (moving.axis === "x") event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (moving.axis !== "x") return;
    const elapsed = event.timeStamp - moving.lastT;
    if (elapsed > 0) moving.vx = (event.clientX - moving.lastX) / elapsed;
    moving.lastX = event.clientX;
    moving.lastT = event.timeStamp;
    // Past the first or last file it gives, but only a third as far.
    const edge = (dx > 0 && at === 0) || (dx < 0 && at === count - 1);
    moving.dx = edge ? dx / 3 : dx;
    const node = slide.current;
    if (node) { node.style.transition = "none"; node.style.transform = `translate3d(${moving.dx}px, 0, 0)`; }
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const moving = drag.current;
    if (!moving || moving.id !== event.pointerId) return;
    drag.current = null;
    if (moving.axis !== "x") return;
    swiped.current = true;
    const by = moving.dx < 0 ? 1 : -1;
    const far = Math.abs(moving.dx) > event.currentTarget.clientWidth * 0.25 || Math.abs(moving.vx) > 0.5;
    if (!(far && Math.sign(moving.vx || moving.dx) === -by && step(by))) settle();
  };
  const onPointerCancel = () => { if (drag.current?.axis === "x") settle(); drag.current = null; };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogPortal>
        <DialogOverlay className="bg-black/90 backdrop-blur-sm dark:bg-black/90" />
        <DialogPrimitive.Popup ref={popupRef} tabIndex={-1} initialFocus={popup} data-media-viewer onKeyDown={arrows}
          className="dark popup-motion fixed inset-0 z-50 flex flex-col text-foreground outline-none">
          {item && <>
            <div className="flex h-12 shrink-0 items-center gap-1 pr-2 pl-4 mt-[env(safe-area-inset-top)]">
              <DialogTitle className="min-w-0 flex-1 truncate text-sm font-normal text-foreground/90" title={item.name}>{item.name}</DialogTitle>
              {count > 1 && <span className="shrink-0 px-2 text-xs text-muted-foreground nums" data-viewer-count>{at + 1} / {count}</span>}
              {item.actions}
              {/* A file with no preview has its one Download in the middle (FilePreview). */}
              {!item.unavailable && item.preview && (
                <ViewerAction label="Download" render={<Button size="icon-sm" variant="ghost" nativeButton={false} render={<a href={item.download ?? item.url} download={item.name} />} />}>
                  <DownloadIcon />
                </ViewerAction>
              )}
              <ViewerAction label="Close" render={<Button size="icon-sm" variant="ghost" onClick={close} />}><XIcon /></ViewerAction>
            </div>
            <div className={cn("relative flex min-h-0 flex-1 items-center justify-center pb-4 sm:px-16", zoomed ? "touch-auto" : "touch-pan-y touch-pinch-zoom")}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
              onClick={(event) => {
                if (swiped.current) { swiped.current = false; return; }
                if (event.target === event.currentTarget || event.target === slide.current) close();
              }}>
              <div ref={slide} key={item.key} data-viewer-item={item.key}
                className={cn("flex size-full min-h-0 items-center justify-center", dir !== 0 && "viewer-slide")}
                style={{ "--viewer-from": `${dir * 24}px` } as CSSProperties}>
                <FilePreview item={item} fill autoPlay={open} onRetry={onRetry} />
              </div>
              {/* On a touch screen a swipe moves, except over a PDF or text, which takes the touch: there the arrows stay. */}
              {at > 0 && <Arrow label="Previous" onClick={() => step(-1)} touch={!swipeable} className="left-3"><ChevronLeftIcon /></Arrow>}
              {at < count - 1 && <Arrow label="Next" onClick={() => step(1)} touch={!swipeable} className="right-3"><ChevronRightIcon /></Arrow>}
            </div>
            {item.caption && <div className="shrink-0 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center text-xs text-muted-foreground">{item.caption}</div>}
          </>}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

function Arrow({ label, onClick, touch, className, children }: { label: string; onClick: () => void; touch: boolean; className?: string; children: ReactNode }) {
  return (
    <ViewerAction label={label} render={
      <Button variant="secondary" size="icon-lg" data-viewer-arrow onClick={onClick}
        className={cn("absolute top-[calc(50%-1.125rem)] rounded-full bg-secondary/70 backdrop-blur-sm", !touch && "pointer-coarse:hidden", className)} />
    }>{children}</ViewerAction>
  );
}
