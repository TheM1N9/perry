"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { BRANDS, type BrandKey } from "@/lib/onboarding-brands";
import type { EngineKind } from "@/convex/lib/engines";
import { copyText } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Small drawn icons of the welcome page, in the prototype's stroke style. */
const PATHS = {
  check: "M20 6 9 17l-5-5",
  arrow: "M5 12h14M13 6l6 6-6 6",
  wifi: "M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01",
  globe: "M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z",
  copy: "M9 9h11v11H9zM5 15V5h10",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  shield: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z",
  mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3",
} as const;

export function Icon({ name, size = 18, className, stroke }: { name: keyof typeof PATHS; size?: number; className?: string; stroke?: number }) {
  return <svg className={cn("ic", className)} viewBox="0 0 24 24" style={{ width: size, height: size, ...(stroke ? { strokeWidth: stroke } : {}) }} aria-hidden><path d={PATHS[name]} /></svg>;
}

export const Tick = ({ size = 12 }: { size?: number }) => <Icon name="check" size={size} stroke={3} />;

/** An engine's official mark, drawn in ink from public/engines/<kind>.svg; fx has only a typographic one. */
export function EngineMark({ kind, size = 19, className }: { kind: EngineKind; size?: number; className?: string }) {
  if (kind === "fx") return <span className={cn("eng word", className)} style={{ width: size, height: size, fontSize: Math.round(size * 0.62) }} aria-hidden>fx</span>;
  return <span className={cn("eng", className)} style={{ width: size, height: size, "--src": `url(/engines/${kind}.svg)` } as CSSProperties} aria-hidden />;
}

/** A brand's own mark, in its own colour. */
export function Brand({ name, size = 19 }: { name: BrandKey; size?: number }) {
  const brand = BRANDS[name];
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden><path fill={`#${brand.hex}`} d={brand.path} /></svg>;
}

/** One element of a step's entrance wave: its own delay, its own distance, never uniform. */
export function R({ d = 0, y = 12, x = 0, as: Tag = "div", className, style, children }: {
  d?: number; y?: number; x?: number; as?: "div" | "p" | "span" | "ol"; className?: string; style?: CSSProperties; children?: ReactNode;
}) {
  return <Tag className={cn("r", className)} style={{ "--d": `${d}ms`, "--y": `${y}px`, "--x": `${x}px`, ...style } as CSSProperties}>{children}</Tag>;
}

/** A step's headline and its subtext: the first two beats of the wave. */
export function Lead({ children, sub, ref }: { children: ReactNode; sub?: ReactNode; ref?: React.Ref<HTMLHeadingElement> }) {
  return (
    <>
      <h1 ref={ref} tabIndex={-1} className="serif r" style={{ "--d": "0ms", "--y": "16px" } as CSSProperties}>{children}</h1>
      {sub && <p className="sub r" style={{ "--d": "70ms", "--y": "10px", "--x": "0px" } as CSSProperties}>{sub}</p>}
    </>
  );
}

export const Spin = () => <span className="spin" role="status" aria-label="Working" />;

/** A step's button row, last beat of the wave. Skip sits here, beside the primary, never in a corner. */
export function Foot({ children }: { children: ReactNode }) {
  return <div className="foot r" style={{ "--d": "200ms", "--y": "6px", "--x": "0px" } as CSSProperties}>{children}</div>;
}

/**
 * A bottom sheet over the card: the iOS drawer curve, a dimmed backdrop that closes it, and Escape to close. Its
 * content stays mounted, so it does not collapse as the sheet slides away; it is inert while closed.
 */
export function Sheet({ open, onClose, children, label }: { open: boolean; onClose: () => void; children: ReactNode; label: string }) {
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose]);
  return (
    <>
      <div className={cn("scrim", open && "on")} onClick={onClose} aria-hidden />
      <div className={cn("sheet", open && "open")} role="dialog" aria-modal="true" aria-label={label} aria-hidden={!open} inert={!open}>{children}</div>
    </>
  );
}

/** Copy to the clipboard, with a tick for a moment. */
export function useCopied(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return [copied, (text) => { void copyText(text).then(() => setCopied(true), () => {}); }];
}

/** Running in Perry's desktop app, which marks its pages (pet/desktop/preload.cjs). */
export const inDesktopApp = () => typeof document !== "undefined" && document.documentElement.hasAttribute("data-desktop-links");
