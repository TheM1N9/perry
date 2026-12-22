"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { Spinner } from "@/components/ui/spinner";
import type { Markdown } from "./markdown";

/** Its code, once fetched. Kept outside React.lazy and next/dynamic: those suspend, and React holds a revealed Suspense
 * boundary back for 300 ms, so every first Markdown file took a third of a second however fast its code arrived. */
let Loaded: typeof Markdown | null = null;
export const loadMarkdown = () => import("./markdown").then((module) => { Loaded = module.Markdown; });
export const MarkdownLoading = () => <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner />Loading…</p>;

/**
 * Markdown (markdown.tsx, with GFM and code highlighting) in its own chunk, for
 * screens that show it only now and then: a file preview, a version opened in
 * Settings. It loads the first time one is shown.
 */
export function LazyMarkdown(props: ComponentProps<typeof Markdown>) {
  const [, setReady] = useState(false);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    // Come between the first render and here: shown now.
    if (Loaded) { setReady(true); return; }
    let live = true;
    loadMarkdown().then(() => { if (live) setReady(true); }, (error: unknown) => { if (live) setFailed({ error }); });
    return () => { live = false; };
  }, []);
  // As a lazy component does: the page's error boundary says so and offers to try again.
  if (failed) throw failed.error;
  return Loaded ? <Loaded {...props} /> : <MarkdownLoading />;
}
