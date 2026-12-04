"use client";

import dynamic from "next/dynamic";
import { Spinner } from "@/components/ui/spinner";

export const loadMarkdown = () => import("./markdown");
export const MarkdownLoading = () => <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner />Loading…</p>;

/**
 * Markdown (markdown.tsx, with GFM and code highlighting) in its own chunk, for
 * screens that show it only now and then: a file preview, a version opened in
 * Settings. It loads the first time one is shown.
 */
export const LazyMarkdown = dynamic(() => loadMarkdown().then((module) => module.Markdown), { loading: MarkdownLoading });
