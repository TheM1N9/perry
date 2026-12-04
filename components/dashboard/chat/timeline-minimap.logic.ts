// Ported from T3 Code (github.com/pingdotgg/t3code, MIT): MessagesTimeline.logic.ts and timelineMinimapItems.ts.

export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_TARGET_OFFSET = 24;
const TIMELINE_MINIMAP_ITEM_SPACING = 8;
// Relative to the chat, not the window, so endpoint previews (centered on their strip) fit above and below the rail.
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "max(4rem, calc(100% - 14.75rem))";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;
// Strips are 2px tall; centers 4px apart or closer merge into one bar once layout rounds their positions.
const TIMELINE_MINIMAP_MIN_MARK_SPACING = 5;
const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 32;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;
const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;
const TIMELINE_MINIMAP_PREVIEW_SOURCE = 1_500;

/** One message you sent, with the last reply of its turn. */
export interface TimelineMinimapItem {
  readonly id: string;
  readonly userText: string;
  readonly assistantText: string | null;
}

/** A turn's range on screen, as indices into the items. */
export interface TimelineMinimapRange {
  readonly start: number;
  readonly end: number;
}

export function deriveTimelineMinimapItems(
  messages: ReadonlyArray<{ readonly id: string; readonly role: string; readonly text: string }>,
): TimelineMinimapItem[] {
  const items: Array<{ id: string; userText: string; assistantText: string | null }> = [];
  for (const message of messages) {
    if (message.role === "user") items.push({ id: message.id, userText: message.text, assistantText: null });
    else if (message.role === "assistant" && items.length > 0) items[items.length - 1].assistantText = message.text;
  }
  return items;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) return 0;
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

/** Strips that fit the measured rail; past that, neighbouring items share one. */
export function resolveTimelineMinimapMarkCount(itemCount: number, railHeight: number): number {
  if (railHeight <= 0) return itemCount;
  const capacity = Math.floor(railHeight / TIMELINE_MINIMAP_MIN_MARK_SPACING) + 1;
  return Math.min(itemCount, Math.max(2, capacity));
}

/** The strip nearest the item's own position on the rail. */
export function resolveTimelineMinimapMarkIndex(itemIndex: number, itemCount: number, markCount: number): number {
  if (markCount >= itemCount) return itemIndex;
  return Math.round((itemIndex / (itemCount - 1)) * (markCount - 1));
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) return null;
  if (input.itemCount === 1) return 0;
  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

/** The first index in [0, count) where `reached` holds, or count. `reached` must be monotonic. */
function firstReached(count: number, reached: (index: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (reached(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * The turns on screen. A turn spans its message up to the next one, so a long reply keeps its strip lit.
 * Positions are read only at the O(log n) rows a binary search visits.
 */
export function resolveTimelineMinimapVisibleRange(input: {
  readonly count: number;
  readonly topAt: (index: number) => number;
  readonly viewTop: number;
  readonly viewBottom: number;
}): TimelineMinimapRange | null {
  const start = Math.max(0, firstReached(input.count, (index) => input.topAt(index) > input.viewTop) - 1);
  const end = firstReached(input.count, (index) => input.topAt(index) >= input.viewBottom) - 1;
  return end < start ? null : { start, end };
}

/** The first message on screen, otherwise the turn being read. */
export function resolveTimelineMinimapCurrentIndex(input: {
  readonly count: number;
  readonly topAt: (index: number) => number;
  readonly bottomAt: (index: number) => number;
  readonly viewTop: number;
  readonly viewBottom: number;
}): number | null {
  const first = firstReached(input.count, (index) => input.bottomAt(index) > input.viewTop);
  if (first < input.count && input.topAt(first) < input.viewBottom) return first;
  return first > 0 ? first - 1 : null;
}

export function resolveTimelineMinimapHasPersistentGutter(sideGutter: number): boolean {
  return sideGutter >= TIMELINE_MINIMAP_PERSISTENT_GUTTER;
}

export function resolveTimelineMinimapHitStrip(measuredSideGutter: number): { left: number; width: number } {
  const sideGutter = Number.isFinite(measuredSideGutter) ? Math.max(0, Math.floor(measuredSideGutter)) : 0;
  if (sideGutter < TIMELINE_MINIMAP_HIT_STRIP_LEFT + TIMELINE_MINIMAP_NAVIGATION_REACH) {
    return { left: 0, width: Math.min(8, sideGutter) };
  }
  return {
    left: TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    width: Math.min(TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH, sideGutter - TIMELINE_MINIMAP_HIT_STRIP_LEFT),
  };
}

export function resolveTimelineMinimapNavigationInteractive(hitStripWidth: number): boolean {
  return hitStripWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

const MARKUP: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\s*(?:`{3,}|~{3,}).*$/gm, " "],
  [/^\s*([-*_])\s*(?:\1\s*){2,}$/gm, " "],
  [/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, " "],
  [/!\[([^\]]*)\]\([^)]*\)/g, "$1"],
  [/\[([^\]]+)\]\([^)]*\)/g, "$1"],
  [/<\/?[a-z][^>]*>/gi, " "],
  [/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, ""],
  [/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2"],
  [/(?<![\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])/g, "$1"],
  [/(?<!\w)_(?=\S)(.+?)(?<=\S)_(?!\w)/g, "$1"],
  [/`+/g, ""],
  [/\s*\|\s*/g, " "],
];

/** Markdown as one line of the text it renders, without markup or link targets. */
export function markdownPlainText(markdown: string): string {
  let text = markdown;
  for (const [pattern, replacement] of MARKUP) text = text.replace(pattern, replacement);
  return text.replace(/\s+/g, " ").trim();
}

// The card shows a few lines; bound the work for long messages.
function previewText(markdown: string | null): string | null {
  if (markdown === null) return null;
  const end = /[\uD800-\uDBFF]/.test(markdown.charAt(TIMELINE_MINIMAP_PREVIEW_SOURCE - 1))
    ? TIMELINE_MINIMAP_PREVIEW_SOURCE - 1
    : TIMELINE_MINIMAP_PREVIEW_SOURCE;
  const compact = markdownPlainText(markdown.slice(0, end));
  return compact.length > 0 ? compact : null;
}

export function resolveTimelineMinimapPreview(item: TimelineMinimapItem | null) {
  return item === null
    ? null
    : { ...item, userText: previewText(item.userText), assistantText: previewText(item.assistantText) };
}
