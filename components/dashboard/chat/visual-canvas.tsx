"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { themeFromTokens, type SayShape as Engine, type Theme } from "sayshape";
import { SayShape } from "sayshape/react";

export type VisualState = ReturnType<Engine["state"]["snapshot"]>;

// Pictures from the web are never loaded (a reply asks first, web-picture.tsx): no hosts are allowed.
const OPTIONS = { presets: true, streamPlaceholders: true, padding: 1, onWarning: () => { /* a part it can't draw is left out, and the rest stays */ } };

/** Perry's tokens as the engine takes them: opaque colours, a half-transparent line worked out on the background. */
function readTokens(element: Element) {
  const style = getComputedStyle(element);
  const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const color = (name: string) => {
    if (!context) return undefined;
    for (const token of ["--background", name]) { context.fillStyle = style.getPropertyValue(token).trim(); context.fillRect(0, 0, 1, 1); }
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  };
  return {
    background: color("--background"), text: color("--foreground"), textSecondary: color("--muted-foreground"), border: color("--border"),
    accent: color("--primary"), onAccent: color("--primary-foreground"), series: [1, 3, 2, 4, 5].map((n) => color(`--chart-${n}`) ?? ""),
    radius: 10, fontSize: 14, fontFamily: style.fontFamily,
  };
}

/** The engine on its canvas, in Perry's colours, light or dark as they change. In a chunk of its own (about 300 KB): visual.tsx loads it with the first visual. */
export function VisualCanvas({ spec, streaming, state, engine, onEmpty }: {
  spec: string; streaming: boolean;
  /** What the owner had set in it before it was scrolled away. */
  state?: VisualState;
  engine: RefObject<Engine | null>;
  /** Written whole, and nothing in it can be drawn. */
  onEmpty: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<Theme | null>(null);
  useLayoutEffect(() => {
    let last = "";
    const read = () => {
      if (!root.current) return;
      const tokens = readTokens(root.current);
      const next = JSON.stringify(tokens);
      if (next !== last) { last = next; setTheme(themeFromTokens(tokens)); }
    };
    read();
    const themed = new MutationObserver(read);
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    return () => themed.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!theme || !engine.current) return;
    // Drawn before the page paints, at its full height, so the chat doesn't jump.
    engine.current.renderNow();
    if (!streaming && !engine.current.tree?.children.length) onEmpty();
  }, [theme, spec, streaming, engine, onEmpty]);
  return <div ref={root}>{theme && <SayShape ref={engine} spec={spec} streaming={streaming} theme={theme} data={state} options={OPTIONS} />}</div>;
}
