"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, useEffect, useState } from "react";

export const PaletteContext = createContext<{ open: () => void }>({ open: () => {} });
export const usePalette = () => useContext(PaletteContext);

/** The palette and cmdk come in their own chunk (command-palette-dialog.tsx), off every page's first load. */
const Dialog = dynamic(() => import("./command-palette-dialog").then((module) => module.CommandPaletteDialog), { ssr: false });

/**
 * Search (⌘K unless changed in Settings). Its code is fetched once the page is
 * idle, so the shortcut opens it at once; pressed sooner, it opens as soon as
 * the code arrives.
 */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [wanted, setWanted] = useState(open);
  if (open && !wanted) setWanted(true);
  useEffect(() => {
    if (wanted) return;
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(() => setWanted(true), { timeout: 5000 });
      return () => cancelIdleCallback(id);
    }
    const timer = window.setTimeout(() => setWanted(true), 2000);
    return () => window.clearTimeout(timer);
  }, [wanted]);
  return wanted ? <Dialog open={open} onOpenChange={onOpenChange} /> : null;
}
