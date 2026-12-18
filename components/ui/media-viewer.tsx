"use client";

import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import type { Previewable } from "./file-preview";
import type { MediaViewerDialog } from "./media-viewer-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

/** One file in the viewer; `key` names it across renders, `caption` and `actions` are extras for this one file. */
export type ViewerItem = Previewable & { key: string; caption?: ReactNode; actions?: ReactNode };

export type MediaViewerProps = {
  /** The files to walk; only read while open, so a closed viewer can be passed `[]`. */
  items: ViewerItem[]; index: number | null; onIndex: (index: number) => void; onClose: () => void; onRetry?: () => void;
};

/** An icon-only control with its name as a tooltip. */
export function ViewerAction({ label, render, children }: { label: string; render: ReactElement; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={render} aria-label={label}>{children}</TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The dialog's code, once fetched. Kept outside React.lazy: a lazy component suspends on its first render even when
 * its code is already here, and React holds a revealed Suspense boundary back for 300 ms. */
let Loaded: typeof MediaViewerDialog | null = null;
let loading: Promise<unknown> | null = null;
const load = () => loading ??= import("./media-viewer-dialog").then((module) => { Loaded = module.MediaViewerDialog; }, () => { loading = null; });
/** The viewers on the page, and the one idle fetch of the code they share: asked for while any is mounted, once. */
let mounted = 0;
let idle: (() => void) | null = null;
function warm() {
  if (++mounted > 1 || Loaded) return;
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(() => { idle = null; void load(); }, { timeout: 5000 });
    idle = () => cancelIdleCallback(id);
  } else {
    const timer = window.setTimeout(() => { idle = null; void load(); }, 2000);
    idle = () => window.clearTimeout(timer);
  }
}
function cool() {
  if (--mounted > 0) return;
  idle?.();
  idle = null;
}

/**
 * The media viewer (media-viewer-dialog.tsx), open while `index` is a number. Nothing is mounted until the first
 * open, so a chat of a hundred messages holds no dialogs; from then on it stays, so a close can fade out. Its code
 * is fetched once the page is idle, so the first open doesn't wait for it.
 */
export function MediaViewer(props: MediaViewerProps) {
  const [used, setUsed] = useState(false);
  const [, setReady] = useState(false);
  if (props.index !== null && !used) setUsed(true);
  // A fetch that failed (the dashboard restarting) closes the open, so the next tap opens, and fetches, again.
  const opening = props.index !== null;
  const { onClose } = props;
  useEffect(() => {
    if (opening && !Loaded) void load().then(() => { if (Loaded) setReady(true); else onClose(); });
  }, [opening, onClose]);
  useEffect(() => { warm(); return cool; }, []);
  return used && Loaded ? <Loaded {...props} /> : null;
}
