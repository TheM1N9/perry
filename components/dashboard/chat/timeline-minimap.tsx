"use client";

// Ported from T3 Code (github.com/pingdotgg/t3code, MIT): TimelineMinimap.tsx and its wiring in MessagesTimeline.tsx.

import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { forwardWheelToTimeline } from "./timeline-minimap-wheel";
import {
  deriveTimelineMinimapItems,
  resolveTimelineMinimapCurrentIndex,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapHitStrip,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapMarkCount,
  resolveTimelineMinimapMarkIndex,
  resolveTimelineMinimapNavigationInteractive,
  resolveTimelineMinimapPreview,
  resolveTimelineMinimapTopPercent,
  resolveTimelineMinimapVisibleRange,
  TIMELINE_MINIMAP_MIN_ITEMS,
  TIMELINE_MINIMAP_TARGET_OFFSET,
  type TimelineMinimapItem,
} from "./timeline-minimap.logic";

// A release outside the window can skip `mouseup`, so the next button-free `mousemove` also counts.
function onMouseButtonsReleased(onRelease: () => void): () => void {
  const check = (event: globalThis.MouseEvent) => {
    if (event.buttons !== 0) return;
    stop();
    onRelease();
  };
  const stop = () => {
    window.removeEventListener("mouseup", check);
    window.removeEventListener("mousemove", check);
  };
  window.addEventListener("mouseup", check);
  window.addEventListener("mousemove", check);
  return stop;
}

/**
 * A rail of strips at the chat's left edge, one per message you sent. Hover previews a turn,
 * click jumps to it. Scrolling writes each strip's in-view flag straight to its node, so a
 * scroll tick re-renders nothing; only a change of current turn re-renders the rail.
 */
export const TimelineMinimap = memo(function TimelineMinimap({ scroller, messages, onNavigate }: {
  scroller: RefObject<HTMLDivElement | null>;
  messages: ReadonlyArray<{ readonly id: string; readonly role: string; readonly text: string }>;
  /** Called before a jump, so the chat stops following the live reply. */
  onNavigate: () => void;
}) {
  const items = useMemo(() => deriveTimelineMinimapItems(messages), [messages]);
  const itemsRef = useRef(items);
  const [stripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const [rows] = useState(() => new Map<string, HTMLElement>());
  const [hasPersistentGutter, setHasPersistentGutter] = useState(false);
  const [hitStrip, setHitStrip] = useState({ left: 0, width: 0 });
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [railHeight, setRailHeight] = useState(0);
  const [passThrough, setPassThrough] = useState(false);
  const pressedOnStripRef = useRef(false);
  const releaseWatches = useRef(new Set<() => void>());
  const refreshFrame = useRef<number | null>(null);

  const rowOf = useCallback((id: string) => {
    const cached = rows.get(id);
    if (cached?.isConnected) return cached;
    rows.clear();
    for (const row of scroller.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []) rows.set(row.dataset.messageId!, row);
    return rows.get(id);
  }, [rows, scroller]);

  const refresh = useCallback(() => {
    const viewport = scroller.current;
    const current = itemsRef.current;
    if (!viewport || current.length < TIMELINE_MINIMAP_MIN_ITEMS) return;
    const rect = viewport.getBoundingClientRect();
    const viewTop = rect.top;
    const viewBottom = rect.top + viewport.clientHeight;
    const topAt = (index: number) => rowOf(current[index].id)?.getBoundingClientRect().top ?? Number.NaN;
    const bottomAt = (index: number) => rowOf(current[index].id)?.getBoundingClientRect().bottom ?? Number.NaN;
    const visible = resolveTimelineMinimapVisibleRange({ count: current.length, topAt, viewTop, viewBottom });
    // Long chats share a strip between items; it is in view if any of them is.
    const stripsInView = new Map<HTMLSpanElement, boolean>();
    for (const [index, item] of current.entries()) {
      const strip = stripMap.get(item.id);
      if (!strip) continue;
      const inView = visible !== null && index >= visible.start && index <= visible.end;
      stripsInView.set(strip, inView || stripsInView.get(strip) === true);
    }
    for (const [strip, inView] of stripsInView) {
      const next = inView ? "true" : "false";
      // Avoid dirtying style state on every scroll tick for unchanged strips.
      if (strip.dataset.inView !== next) strip.dataset.inView = next;
    }
    // Ignore rows ending within the offset a jump leaves above its target, or Next keeps
    // retargeting the same row. 1px absorbs device-pixel scroll rounding.
    const nextCurrentIndex = resolveTimelineMinimapCurrentIndex({
      count: current.length, topAt, bottomAt, viewTop: viewTop + TIMELINE_MINIMAP_TARGET_OFFSET + 1, viewBottom,
    });
    setCurrentIndex(nextCurrentIndex);
    // The exact bottom: Next can still scroll inside the follow zone.
    setAtEnd(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1);
  }, [rowOf, scroller, stripMap]);

  const scheduleRefresh = useCallback(() => {
    if (refreshFrame.current !== null) return;
    refreshFrame.current = requestAnimationFrame(() => {
      refreshFrame.current = null;
      refresh();
    });
  }, [refresh]);

  useLayoutEffect(() => {
    itemsRef.current = items;
    // Rows that left the page (the chat's window of mounted rows moved) must not stay held here with all their DOM;
    // rowOf fills the cache again on its next lookup.
    rows.clear();
    scheduleRefresh();
  }, [items, railHeight, rows, scheduleRefresh]);

  useLayoutEffect(() => {
    const viewport = scroller.current;
    const lane = viewport?.firstElementChild;
    if (!viewport || !(lane instanceof HTMLElement)) return;
    let measuredWidths = "";
    const measureGutter = () => {
      const widths = `${viewport.clientWidth}:${lane.clientWidth}`;
      if (widths === measuredWidths) return;
      measuredWidths = widths;
      const sideGutter = lane.getBoundingClientRect().left - viewport.getBoundingClientRect().left;
      setHasPersistentGutter(resolveTimelineMinimapHasPersistentGutter(sideGutter));
      const next = resolveTimelineMinimapHitStrip(sideGutter);
      setHitStrip((current) => (current.left === next.left && current.width === next.width ? current : next));
    };
    // The lane grows with every streamed chunk; only a width change moves the gutter.
    const observer = new ResizeObserver(() => {
      measureGutter();
      scheduleRefresh();
    });
    observer.observe(viewport);
    observer.observe(lane);
    viewport.addEventListener("scroll", scheduleRefresh, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", scheduleRefresh);
      if (refreshFrame.current !== null) cancelAnimationFrame(refreshFrame.current);
      refreshFrame.current = null;
    };
  }, [scroller, scheduleRefresh]);

  useEffect(() => {
    const watches = releaseWatches.current;
    return () => {
      for (const stop of watches) stop();
      watches.clear();
      rows.clear();
    };
  }, [rows]);

  const watchRelease = (onRelease: () => void) => {
    const stop = onMouseButtonsReleased(() => {
      releaseWatches.current.delete(stop);
      onRelease();
    });
    releaseWatches.current.add(stop);
  };

  const wheelTargetRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (scroller.current) forwardWheelToTimeline(event, scroller.current);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [scroller]);

  const railRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    setRailHeight(node.getBoundingClientRect().height);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setRailHeight(entry.contentRect.height);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const select = (item: TimelineMinimapItem) => {
    const viewport = scroller.current;
    const row = rowOf(item.id);
    if (!viewport || !row) return;
    onNavigate();
    const top = viewport.scrollTop + row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - TIMELINE_MINIMAP_TARGET_OFFSET;
    viewport.scrollTo({ top, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };

  const resolvedActiveIndex = activeIndex !== null && activeIndex < items.length ? activeIndex : null;
  const activeItem = resolveTimelineMinimapPreview(resolvedActiveIndex === null ? null : (items[resolvedActiveIndex] ?? null));
  const navigationInteractive = resolveTimelineMinimapNavigationInteractive(hitStrip.width) && !passThrough;
  const activeTopPercent = resolvedActiveIndex === null ? 0 : resolveTimelineMinimapTopPercent(resolvedActiveIndex, items.length);
  const resolvedCurrentIndex = currentIndex !== null && currentIndex >= 0 && currentIndex < items.length ? currentIndex : null;
  const previousItem = resolvedCurrentIndex === null ? null : (items[resolvedCurrentIndex - 1] ?? null);
  const nextItem = resolvedCurrentIndex === null || atEnd ? null : (items[resolvedCurrentIndex + 1] ?? null);

  // A rail too short for every item groups neighbours onto one strip; the pointer and keyboard still resolve single items.
  const markCount = resolveTimelineMinimapMarkCount(items.length, railHeight);
  const marks: TimelineMinimapItem[][] = Array.from({ length: markCount }, () => []);
  for (const [index, item] of items.entries()) marks[resolveTimelineMinimapMarkIndex(index, items.length, markCount)]?.push(item);
  const activeMarkIndex = resolvedActiveIndex === null ? null : resolveTimelineMinimapMarkIndex(resolvedActiveIndex, items.length, markCount);

  const indexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return resolveTimelineMinimapIndexFromPointer({ itemCount: items.length, railTop: rect.top, railHeight: rect.height, pointerY: event.clientY });
  };
  const moveActiveIndex = (delta: number) => {
    setActiveIndex((current) => Math.max(0, Math.min(items.length - 1, (current ?? 0) + delta)));
  };

  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS) return null;

  return (
    <div
      className={cn(
        "group/minimap pointer-events-none absolute inset-y-0 left-0 z-20 hidden w-18 [@media(pointer:fine)]:block",
        hasPersistentGutter ? "opacity-100" : "opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100",
      )}
      data-testid="timeline-minimap"
      data-persistent-gutter={hasPersistentGutter ? "true" : "false"}
      ref={wheelTargetRef}
    >
      <div className="relative h-full w-full select-none">
        <div
          className={cn("absolute top-1/2 -translate-y-1/2", hitStrip.width > 0 && !passThrough ? "pointer-events-auto" : "pointer-events-none")}
          ref={railRef}
          onMouseDown={() => {
            if (pressedOnStripRef.current) return;
            pressedOnStripRef.current = true;
            watchRelease(() => {
              pressedOnStripRef.current = false;
            });
          }}
          onMouseMove={(event) => {
            // A text selection dragged across the rail keeps selecting the chat beneath it.
            if (event.buttons === 0 || pressedOnStripRef.current || passThrough) return;
            setPassThrough(true);
            watchRelease(() => setPassThrough(false));
          }}
          style={{ height: resolveTimelineMinimapHeightStyle(items.length), left: hitStrip.left, width: hitStrip.width }}
        >
          <NavigationButton direction="previous" disabled={previousItem === null} interactive={navigationInteractive}
            onClick={() => { if (previousItem) select(previousItem); }} />
          <button
            aria-label={`Jump to message: ${activeItem?.userText ?? "Your message"}`}
            className="absolute inset-y-0 left-0 w-full cursor-pointer bg-transparent before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            onBlur={() => setActiveIndex(null)}
            onClick={(event) => {
              // A click from a key or a screen reader has no pointer position: it means the turn in the preview.
              const nextIndex = event.detail === 0 ? resolvedActiveIndex : indexFromPointer(event);
              const selected = nextIndex === null ? null : (items[nextIndex] ?? null);
              if (selected) select(selected);
              event.currentTarget.blur();
            }}
            onFocus={() => setActiveIndex((current) => current ?? resolvedCurrentIndex ?? 0)}
            // Capture, so Escape dismisses the preview before the chat's own Escape handlers see it.
            onKeyDownCapture={(event) => {
              if (event.key !== "Escape" || activeItem === null || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              event.preventDefault();
              event.stopPropagation();
              setActiveIndex(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); moveActiveIndex(1); }
              else if (event.key === "ArrowUp") { event.preventDefault(); moveActiveIndex(-1); }
              else if (event.key === "Home") { event.preventDefault(); setActiveIndex(0); }
              else if (event.key === "End") { event.preventDefault(); setActiveIndex(items.length - 1); }
              else if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                if (resolvedActiveIndex !== null) select(items[resolvedActiveIndex]);
              }
            }}
            onMouseLeave={() => setActiveIndex(null)}
            onMouseMove={(event) => {
              if (event.buttons !== 0 && !pressedOnStripRef.current) return;
              setActiveIndex(indexFromPointer(event));
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            {marks.map((markItems, index) => {
              const distance = activeMarkIndex === null ? null : Math.abs(index - activeMarkIndex);
              return (
                // The in-view band and the hover fisheye change on every scroll tick and pointer
                // move, so a strip animates only transform and opacity.
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-transform duration-150 after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:opacity-0 after:transition-opacity after:duration-150 data-[in-view=true]:after:opacity-100",
                    distance === 0 ? "bg-muted-foreground/60" : "bg-muted-foreground/25",
                    distance === 0 ? "scale-x-100" : distance === 1 ? "scale-x-[0.667]" : distance === 2 ? "scale-x-[0.417]" : "scale-x-[0.333]",
                  )}
                  data-in-view="false"
                  data-minimap-strip
                  key={markItems[0]?.id ?? index}
                  ref={(node) => {
                    if (!node) return;
                    for (const item of markItems) stripMap.set(item.id, node);
                    return () => {
                      for (const item of markItems) if (stripMap.get(item.id) === node) stripMap.delete(item.id);
                    };
                  }}
                  style={{ top: `${resolveTimelineMinimapTopPercent(index, markCount)}%` }}
                />
              );
            })}
            {activeItem ? (
              // Display only: it overlaps the messages, and the strip keeps tracking beneath it.
              <span className="pointer-events-none absolute left-8 w-80 -translate-y-1/2" style={{ top: `${activeTopPercent}%` }} data-minimap-preview>
                <span className="block rounded-lg bg-popover p-3 text-left text-popover-foreground shadow-md ring-1 ring-foreground/10">
                  <span className="block max-w-full truncate text-sm font-medium leading-5">{activeItem.userText ?? "Your message"}</span>
                  {activeItem.assistantText ? (
                    <span className="mt-1 line-clamp-3 text-sm leading-5 text-muted-foreground">{activeItem.assistantText}</span>
                  ) : null}
                </span>
              </span>
            ) : null}
          </button>
          <NavigationButton direction="next" disabled={nextItem === null} interactive={navigationInteractive}
            onClick={() => { if (nextItem) select(nextItem); }} />
        </div>
      </div>
    </div>
  );
});

function NavigationButton({ direction, disabled, interactive, onClick }: {
  direction: "previous" | "next";
  disabled: boolean;
  interactive: boolean;
  onClick: () => void;
}) {
  const previous = direction === "previous";
  const label = previous ? "Previous turn" : "Next turn";
  const Icon = previous ? ChevronUpIcon : ChevronDownIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "absolute left-1 z-10 inline-flex -translate-x-1/2 opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100",
              interactive ? "pointer-events-auto" : "pointer-events-none",
              previous ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]",
            )}
          />
        }
      >
        <Button aria-label={label} disabled={disabled} onClick={onClick} size="icon-xs" type="button" variant="ghost">
          <Icon className="size-4 text-foreground/90" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={previous ? "top" : "bottom"}>{label}</TooltipContent>
    </Tooltip>
  );
}
