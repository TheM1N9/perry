/**
 * Visuals in a reply: a fenced `sayshape` block (https://github.com/premmannava/sayshape, MIT) is drawn as a chart,
 * figures, a table or a calculator. The dashboard and the pet draw it live as it is written (chat/visual.tsx), the phone
 * app shows Perry's picture of it (server/visual.ts), and a channel that shows only words gets its title.
 * Nothing in a block runs as code. Shared with the phone app, so nothing here loads the engine.
 */
export const VISUAL = "sayshape";

export type VisualPiece = { type: "text"; text: string } | { type: "visual"; spec: string; closed: boolean };

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;

export const hasVisual = (text: string) => text.includes(VISUAL) && /^ {0,3}(?:`{3,}|~{3,})[ \t]*sayshape\b/m.test(text);

/** The text cut at its visuals, in order. One still being written is there too, not `closed`. A block quoted inside another fence is text. */
export function splitVisuals(text: string): VisualPiece[] {
  if (!hasVisual(text)) return text ? [{ type: "text", text }] : [];
  const pieces: VisualPiece[] = [];
  let lines: string[] = [];
  let fence: { mark: string; visual: boolean } | null = null;
  const flush = (visual: boolean, closed: boolean) => {
    const body = lines.join("\n");
    lines = [];
    if (visual) pieces.push({ type: "visual", spec: body, closed });
    else if (body.trim()) pieces.push({ type: "text", text: body });
  };
  for (const line of text.split("\n")) {
    const match = FENCE.exec(line);
    if (!fence) {
      if (match) {
        fence = { mark: match[1]!, visual: match[2] === VISUAL };
        if (fence.visual) { flush(false, true); continue; }
      }
      lines.push(line);
    } else if (match && !match[2] && match[1]![0] === fence.mark[0] && match[1]!.length >= fence.mark.length) {
      if (fence.visual) flush(true, true); else lines.push(line);
      fence = null;
    } else lines.push(line);
  }
  flush(fence?.visual ?? false, false);
  return pieces;
}

/** What a visual is called: its report's or first element's quoted words. */
export function visualTitle(spec: string): string {
  const line = spec.split("\n").find((line) => /^\s*(?:report|text|chart|table|stat|flow|tree|board|schedule|compare|details|meter)\b.*"/.test(line));
  const title = line?.match(/"((?:[^"\\]|\\.)*)"/)?.[1]?.replace(/\{[^}]*\}/g, "").trim();
  return title ? title.slice(0, 80) : "Visual";
}

/** The words alone, for a channel, a notification or anything else that can't draw: each visual is its title. */
export function withoutVisuals(text: string): string {
  if (!hasVisual(text)) return text;
  return splitVisuals(text).map((piece) => piece.type === "text" ? piece.text : `[${visualTitle(piece.spec)}: open this chat in Perry to see it]`).join("\n");
}

/** The longest spec asked for in an address: the phone's way to Perry (server/anywhere-worker.mjs) takes 16 KB of headers. */
export const MAX_VISUAL_CHARS = 12_000;

/** The spec as an address carries it (base64url of its UTF-8), or null when it is too long for one. */
export function encodeVisual(spec: string): string | null {
  let bytes = "";
  for (const byte of new TextEncoder().encode(spec)) bytes += String.fromCharCode(byte);
  const encoded = btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return encoded.length > MAX_VISUAL_CHARS ? null : encoded;
}
