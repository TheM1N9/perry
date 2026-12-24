/**
 * Visuals in a reply: a fenced `sayshape` block (https://github.com/premmannava/sayshape, MIT) is drawn as a chart,
 * figures, a table or a calculator. The dashboard and the pet draw it live as it is written (chat/visual.tsx), the phone
 * app shows Perry's picture of it (server/visual.ts), and a channel that shows only words gets its title.
 * Nothing in a block runs as code. Shared with the phone app, so nothing here loads the engine.
 */
export const VISUAL = "sayshape";

export type VisualPiece = { type: "text"; text: string } | { type: "visual"; spec: string; closed: boolean; prefix?: string };

const MARK = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}>[ \t]?/;
const LIST = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}/;

export const hasVisual = (text: string) => text.includes(VISUAL) && /(?:```|~~~)[ \t]*sayshape(?=\s|$)/.test(text);

// A quote repeats its marker on each line. A list repeats only the indentation of its marker.
type Container = "quote" | number;

function opening(raw: string) {
  let line = raw;
  const containers: Container[] = [];
  for (;;) {
    const quote = QUOTE.exec(line);
    const prefix = quote ?? LIST.exec(line);
    if (!prefix) break;
    containers.push(quote ? "quote" : prefix[0].length);
    line = line.slice(prefix[0].length);
  }
  const match = MARK.exec(line);
  if (!match) return null;
  const mark = match[1]!;
  // Backticks are forbidden only in the info string of a backtick fence.
  const info = line.slice(match[0].length).trim();
  if (mark[0] === "`" && info.includes("`")) return null;
  const prefix = raw.slice(0, raw.length - line.length);
  return { mark, prefix, containers, lastQuote: containers.lastIndexOf("quote"), visual: info.match(/^\S+/)?.[0] === VISUAL };
}

function inside(line: string, { containers, lastQuote }: NonNullable<ReturnType<typeof opening>>): string | null {
  for (const [index, container] of containers.entries()) {
    if (container === "quote") {
      const prefix = QUOTE.exec(line);
      if (!prefix) return null;
      line = line.slice(prefix[0].length);
    } else {
      // A blank line may omit list indentation, but it must still include every quote marker.
      if (!line.startsWith(" ".repeat(container))) return index < lastQuote || line.trim() ? null : "";
      line = line.slice(container);
    }
  }
  return line;
}

/** The text cut at its visuals, in order. One still being written is there too, not `closed`. A block quoted inside another fence is text. */
export function splitVisuals(text: string): VisualPiece[] {
  if (!hasVisual(text)) return text ? [{ type: "text", text }] : [];
  const pieces: VisualPiece[] = [];
  let lines: string[] = [];
  let fence: ReturnType<typeof opening> = null;
  const flush = (visual: boolean, closed: boolean) => {
    const body = lines.join("\n");
    lines = [];
    if (visual) pieces.push({ type: "visual", spec: body, closed, ...(fence?.prefix && { prefix: fence.prefix }) });
    else if (body.trim()) pieces.push({ type: "text", text: body });
  };
  for (const line of text.split("\n")) {
    if (fence) {
      const body = inside(line, fence);
      if (body !== null) {
        const end = MARK.exec(body);
        if (end && end[1]!.startsWith(fence.mark) && !body.slice(end[0].length).trim()) {
          if (fence.visual) flush(true, true); else lines.push(line);
          fence = null;
        } else lines.push(fence.visual ? body : line);
        continue;
      }
      // The Markdown container ended without an explicit closing fence.
      if (fence.visual) flush(true, true);
    }
    fence = opening(line);
    if (fence?.visual) flush(false, true);
    else lines.push(line);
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
  return splitVisuals(text).map((piece) => piece.type === "text" ? piece.text : `${piece.prefix ?? ""}[${visualTitle(piece.spec)}]`).join("\n");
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
