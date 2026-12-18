/**
 * Pictures and file links that stand on lines of their own, one after another, as one run: a reply that posts seven
 * slides in a row shows them as one collage (markdown.tsx, MediaRun), and a clip linked on its own line as a tile. A
 * paragraph joins a run when all it holds, besides line breaks, is pictures, or links with nothing else around them.
 * The run is a `div[data-media-run]` whose children are exactly those paragraphs; what each one is gets decided where
 * it renders, which knows the chat's files.
 */
export type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };

const blank = (node: HastNode) => node.type === "text" && !node.value?.trim();
const isBreak = (node: HastNode) => node.type === "element" && node.tagName === "br";

/**
 * A link that may be to a file Perry made: words alone (a linked picture or badge stays as written), to a file: address
 * or a path with an extension. A web page or one of Perry's pages never is.
 */
function fileLink(node: HastNode) {
  const href = String(node.properties?.href ?? "");
  return (node.children ?? []).every((child) => child.type === "text")
    && (/^file:/i.test(href) || (!/^[a-zA-Z][\w+.-]+:/.test(href) && !href.startsWith("#") && /\.[\w]{1,8}(?:[#:][\w-]*)?$/.test(href)));
}

/** What a paragraph shows when it joins a run: its pictures and file links, in order; null when it holds anything else. */
export function runPieces(paragraph: HastNode): HastNode[] | null {
  if (paragraph.type !== "element" || paragraph.tagName !== "p") return null;
  const pieces = (paragraph.children ?? []).filter((child) => !blank(child) && !isBreak(child));
  return pieces.length && pieces.every((piece) => piece.type === "element" && (piece.tagName === "img" || (piece.tagName === "a" && fileLink(piece)))) ? pieces : null;
}

export const textOf = (node: HastNode): string => node.type === "text" ? node.value ?? "" : (node.children ?? []).map(textOf).join("");

function group(parent: HastNode) {
  const children = parent.children;
  if (!children) return;
  const out: HastNode[] = [];
  let run: HastNode | null = null;
  for (const child of children) {
    if (runPieces(child)) {
      if (!run) out.push(run = { type: "element", tagName: "div", properties: { dataMediaRun: "" }, children: [] });
      run.children!.push(child);
      continue;
    }
    // A line break between two such paragraphs doesn't end the run.
    if (run && blank(child)) continue;
    run = null;
    out.push(child);
    // A list item or a quote can hold a run of its own.
    if (child.type === "element" && child.tagName !== "pre" && child.tagName !== "code") group(child);
  }
  parent.children = out;
}

/** The rehype plugin. */
export const mediaRuns = () => (tree: HastNode) => group(tree);
