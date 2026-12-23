"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * Where the reader left a chat: following its end, or a row (data-message-id) and how far below the top it sat; inside a
 * message's words, the block of them read last (`block`), since a long reply is one row taller than many screens and
 * what sits above its words (the activity) can come back shorter while it loads.
 */
type Place = { following: boolean; key?: string; block?: number; offset: number; fromBottom: number };

/** A message's top-level blocks of words (paragraphs, lists, code), in order. */
const blocksOf = (row: Element) => [...(row.querySelector("[data-message-text] .prose-chat")?.children ?? [])];

/** The first of these (in order down the page) whose bottom is below `top`, or -1: a binary search, a few reads. */
function firstBelow(items: Element[], top: number) {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (items[middle]!.getBoundingClientRect().bottom > top) high = middle; else low = middle + 1;
  }
  return low < items.length ? low : -1;
}
/** How long scrolling rests before its place is noted: nothing is measured while it moves. */
const NOTE_AFTER_MS = 150;
const PLACES = "perry.chat.scroll";
const MAX_PLACES = 50;

function readPlaces(): Record<string, Place> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(PLACES) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as Record<string, Place> : {};
  } catch { return {}; }
}

function writePlace(scope: string, place: Place) {
  try {
    const places = readPlaces();
    delete places[scope];
    places[scope] = place;
    const keys = Object.keys(places);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PLACES))) delete places[old];
    sessionStorage.setItem(PLACES, JSON.stringify(places));
  } catch { /* storage full or blocked: the chat opens at its end next time */ }
}

/** Whether this chat was left somewhere in its history, so its row has to be on the page for it to open there. */
export function leftInHistory(scope: string): boolean {
  const place = readPlaces()[scope];
  return Boolean(place && !place.following);
}

/**
 * Native anchoring keeps history steady; this only owns the intent to follow, and where each chat was left: coming
 * back to a chat (or reloading it) finds it where it was read, or at its end if the reader was following it.
 * `ready`: the chat's first page is on screen, so a remembered row can be found. `endMounted`: the bottom of the
 * scroller is the chat's end; when newer rows wait below a window of them, reaching the bottom does not follow.
 */
export function useChatScroll(scope: string | null, ready = true, endMounted = true) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const readerScrolling = useRef(false);
  const readerRevision = useRef(0);
  const previousTop = useRef(0);
  const pagination = useRef<{ element: Element; offset: number } | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const endIsMounted = useRef(endMounted);
  useLayoutEffect(() => { endIsMounted.current = endMounted; }, [endMounted]);

  const release = useCallback(() => {
    readerRevision.current += 1;
    following.current = false;
    readerScrolling.current = false;
    pagination.current = null;
    setAtBottom(false);
    // Also cancel any browser-initiated smooth navigation before it moves again.
    const element = scroller.current;
    if (element) element.scrollTo({ top: element.scrollTop, behavior: "instant" });
  }, []);

  const followLiveReply = useCallback(() => {
    const element = scroller.current;
    if (!element || !following.current || pagination.current) return;
    element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
    previousTop.current = element.scrollTop;
  }, []);

  const restored = useRef<string | null>(null);
  // Where the reader is, noted once scrolling rests, and once more on the way out.
  const noting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const followingNoted = useRef<string | null>(null);
  const note = useCallback(() => {
    clearTimeout(noting.current);
    noting.current = undefined;
    const element = scroller.current;
    if (!element || !scope || restored.current !== scope) return;
    // Following, there is nothing more to say than that: a streaming reply scrolls every frame.
    if (following.current) {
      if (followingNoted.current !== scope) writePlace(scope, { following: true, offset: 0, fromBottom: 0 });
      followingNoted.current = scope;
      return;
    }
    followingNoted.current = null;
    const top = element.getBoundingClientRect().top;
    const rows = [...element.querySelectorAll("[data-message-id]")];
    const row = rows[firstBelow(rows, top)];
    const blocks = row ? blocksOf(row) : [];
    const block = firstBelow(blocks, top);
    const anchor = block >= 0 ? blocks[block] : row;
    writePlace(scope, {
      following: following.current, key: row?.getAttribute("data-message-id") ?? undefined, ...(block >= 0 ? { block } : {}),
      offset: anchor ? anchor.getBoundingClientRect().top - top : 0, fromBottom: element.scrollHeight - element.clientHeight - element.scrollTop,
    });
  }, [scope]);
  const onScroll = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const bottom = element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
    // Layout/anchoring events never reclaim follow after an explicit release.
    // Scrolling down to the actual end is the reader's opt-in to follow again.
    if (readerScrolling.current && element.scrollTop > previousTop.current && bottom && endIsMounted.current) {
      following.current = true;
      readerScrolling.current = false;
    }
    previousTop.current = element.scrollTop;
    setAtBottom(following.current && bottom);
    clearTimeout(noting.current);
    noting.current = setTimeout(note, NOTE_AFTER_MS);
  }, [note]);

  const jumpToLatest = useCallback(() => {
    pagination.current = null;
    readerScrolling.current = false;
    following.current = true;
    setAtBottom(true);
    // An immediate jump cannot race streamed layout or subsequent reader input,
    // and also respects reduced motion without a separate animation lifecycle.
    followLiveReply();
  }, [followLiveReply]);

  /** Keep the row being read where it is while rows come or go around it. `stop`: the reader asked (a click), so any
   * scrolling stops; rows mounted as the reader scrolls on leave the scrolling alone (they are reading, not following). */
  const beginPagination = useCallback((stop = true) => {
    if (stop) release();
    const element = scroller.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const anchor = [...element.querySelectorAll("[data-role]")]
      .find((row) => row.getBoundingClientRect().bottom > top);
    if (anchor) pagination.current = { element: anchor, offset: anchor.getBoundingClientRect().top - top };
  }, [release]);

  const restorePagination = useCallback(() => {
    const element = scroller.current;
    const anchor = pagination.current;
    if (!element || !anchor) return;
    pagination.current = null;
    if (element.contains(anchor.element)) {
      // Correct only what native anchoring did not already preserve. Heights
      // below the anchor (including a growing live reply) do not enter this sum.
      // Nothing to correct writes nothing: a write stops a smooth scroll on its way.
      const drift = anchor.element.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
      if (Math.abs(drift) >= 1) element.scrollTop += drift;
    }
    previousTop.current = element.scrollTop;
  }, []);

  useLayoutEffect(() => {
    pagination.current = null;
    readerScrolling.current = false;
    following.current = true;
    previousTop.current = 0;
    setAtBottom(true);
    // Each arrival in a chat puts its place back, also after a visit to the new-chat screen (no scope) in between.
    restored.current = null;
  }, [scope]);

  // Back in a chat left mid-history, the row read last is put back where it was, once the chat is on screen.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!scope || !ready || !element || restored.current === scope) return;
    restored.current = scope;
    const place = readPlaces()[scope];
    if (!place || place.following) return;
    const row = place.key ? element.querySelector(`[data-message-id="${CSS.escape(place.key)}"]`) : null;
    const block = row && place.block !== undefined ? blocksOf(row)[place.block] : undefined;
    const anchor = block ?? (place.block === undefined ? row : null);
    following.current = false;
    if (anchor) element.scrollTop += anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - place.offset;
    else element.scrollTop = element.scrollHeight - element.clientHeight - place.fromBottom;
    previousTop.current = element.scrollTop;
    // Put back at the very end (nothing new since), the chat follows again, as if never left.
    const bottom = element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
    following.current = bottom;
    setAtBottom(bottom);
  }, [scope, ready]);

  useEffect(() => {
    window.addEventListener("pagehide", note);
    return () => {
      window.removeEventListener("pagehide", note);
      clearTimeout(noting.current);
      noting.current = undefined;
    };
  }, [note]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    // Not a new baseline for the direction (previousTop): scrolling runs off the main thread, so by the time a passive
    // wheel or key listener runs its scroll may already be applied, and the scroll event that reaches the end would
    // compare equal and never follow. The last scroll event is the baseline.
    const readerInput = () => {
      release();
      readerScrolling.current = true;
    };
    // Down while following is where the chat is going anyway: it keeps following (at the end there is nothing to
    // scroll, so no scroll event would ever win it back).
    const wheel = (event: WheelEvent) => { if (!(following.current && event.deltaY > 0)) readerInput(); };
    // A touch is reader input once the finger moves the page back up (downwards on the screen); a tap, or a swipe
    // towards the end while following, leaves following on.
    let touchY: number | undefined;
    const touchstart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY;
      if (!following.current) readerInput();
    };
    const touchmove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      const last = touchY;
      touchY = y;
      if (!following.current || last === undefined || y === undefined || y <= last) return;
      readerInput();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      if (following.current && (["ArrowDown", "PageDown", "End"].includes(event.key) || (event.key === " " && !event.shiftKey))) return;
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) readerInput();
    };
    const click = (event: MouseEvent) => {
      // Capture runs before a fold (WorkSummary, LiveWork and its step line)
      // or a step in it changes layout, including clicks synthesized by
      // keyboard activation. Up next and the lines before it grow the content
      // like a reply does, so the observer below follows them.
      if (event.target instanceof Element && event.target.closest("[data-work] button[aria-expanded], [data-work-steps] button[aria-expanded], [data-work-timeline] button[aria-expanded], [data-agent-ask] button[aria-expanded]")) release();
    };
    const pointerdown = (event: PointerEvent) => {
      if (event.target === element) readerInput(); // Native scrollbar drag/track.
    };
    element.addEventListener("wheel", wheel, { passive: true });
    element.addEventListener("touchstart", touchstart, { passive: true });
    element.addEventListener("touchmove", touchmove, { passive: true });
    element.addEventListener("keydown", keydown);
    element.addEventListener("click", click, true);
    element.addEventListener("pointerdown", pointerdown);
    const observer = new ResizeObserver(followLiveReply);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("touchstart", touchstart);
      element.removeEventListener("touchmove", touchmove);
      element.removeEventListener("keydown", keydown);
      element.removeEventListener("click", click, true);
      element.removeEventListener("pointerdown", pointerdown);
    };
  }, [release, followLiveReply]);

  return { scroller, atBottom, onScroll, followLiveReply, jumpToLatest, release, readerRevision, beginPagination, restorePagination };
}
