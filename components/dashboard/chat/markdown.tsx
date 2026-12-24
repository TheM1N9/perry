"use client";

import { FileTextIcon, PuzzleIcon } from "lucide-react";
import Link from "next/link";
import { createContext, isValidElement, memo, useContext, useMemo, useRef, type ComponentProps, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps, type Options as RenderOptions } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { SKILL_MENTION } from "@/convex/lib/commands";
import { VISUAL } from "@/lib/visual";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { readyHighlighter } from "@/lib/highlighter";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { streamingMarkdown } from "./streaming-markdown";
import { growMarkdownBlocks, splitMarkdownBlocks, type BlockCache } from "./markdown-blocks";
import { DrawnVisual, Visual } from "./visual";
import { pictureSite, WebPicture } from "./web-picture";
import { mediaRuns, runPieces, textOf as hastText, type HastNode } from "./media-runs";
import { chatMedia, Chip, InMediaGroup, isAudio, isPicture, isVideo, mediaKey, Tiles, useMedia, type ChatMedia } from "./message-media";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import { AudioPlayer } from "@/components/ui/media-player";

/** The text of a React node tree, for copying a code block. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

/** The language a fenced block names, from the class react-markdown gives its code. */
function languageOf(node: ReactNode): string | undefined {
  const child = Array.isArray(node) ? node[0] : node;
  const className = child && typeof child === "object" && "props" in child ? (child.props as { className?: string }).className : undefined;
  return className?.match(/language-([\w+-]+)/)?.[1];
}

/** A file of the chat's, as the viewer shows it. */
function fileMedia(file: ChatFile, path: string): ChatMedia {
  return chatMedia({ url: file.url, name: file.name ?? path.split(/[\\/]/).pop() ?? path, contentType: file.contentType ?? "application/octet-stream" });
}

/** A picture of Perry's own (on this origin, or in the page already), as the viewer shows it. */
const pictureMedia = (src: string, alt?: string): ChatMedia =>
  ({ key: mediaKey(src), name: alt || "Picture", url: src, download: src, preview: "image", contentType: "image/png" });

/**
 * A reply's link to a file on this computer: one of the chat's files opens in the message's media viewer (a click
 * with a modifier still opens it in a tab); any other path is shown and not followed (a path is no page of Perry's,
 * so following it would only open Perry again).
 */
function FileLink({ path, children }: { path: string; children: ReactNode }) {
  const file = chatFile(useContext(ChatFiles), path);
  if (file) return <InMediaGroup><OpenFile media={fileMedia(file, path)} title={file.path}>{children}</OpenFile></InMediaGroup>;
  return <span title={`${path} (not a file Perry can open from here)`} data-file-path className="inline-flex items-baseline gap-1 font-medium">
    <FileTypeIcon name={path} className="size-3.5 self-center text-muted-foreground" />{children}
  </span>;
}

function OpenFile({ media, title, children }: { media: ChatMedia; title: string; children: ReactNode }) {
  const items = useMemo(() => [media], [media.key, media.url]); // eslint-disable-line react-hooks/exhaustive-deps -- the same file
  const { ref, open } = useMedia<HTMLAnchorElement>(items);
  return <a ref={ref} href={media.url} title={title} data-file-link className="inline-flex items-baseline gap-1"
    onClick={(event) => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); open(media.key); }}>
    <FileTypeIcon name={media.name} contentType={media.contentType} className="size-3.5 self-center" />{children}
  </a>;
}

/** A picture among the words, which opens in the message's media viewer. */
function InlinePicture({ media, onError }: { media: ChatMedia; onError?: () => void }) {
  const items = useMemo(() => [media], [media.key, media.url]); // eslint-disable-line react-hooks/exhaustive-deps -- the same picture
  const { ref, open } = useMedia<HTMLButtonElement>(items);
  // A picture can be a link's words: the tap opens the picture, not the link.
  return <button ref={ref} type="button" onClick={(event) => { event.preventDefault(); event.stopPropagation(); open(media.key); }} aria-label={`Preview ${media.name}`}
    className="inline-block max-w-full cursor-zoom-in rounded-lg align-bottom outline-none focus-visible:ring-2 focus-visible:ring-ring">
    {/* eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media */}
    <img src={media.url} alt={media.name} loading="lazy" decoding="async" onError={onError} className="my-0 rounded-lg" />
  </button>;
}

/**
 * A reply's picture. One on this computer (a chart it saved, a screenshot) is shown from the media server when it is
 * one of the chat's files, and named like any other path when it is not; a path in an <img> would only break. One on
 * the web waits for a tap (web-picture.tsx). Each opens in the message's media viewer.
 */
function ChatImage({ src, alt }: { src: string; alt?: string }) {
  const files = useContext(ChatFiles);
  const path = filePath(src);
  if (path === null) {
    const site = pictureSite(src);
    if (site) return <WebPicture key={src} src={src} alt={alt ?? ""} site={site}
      show={(image, onError) => <InMediaGroup><InlinePicture media={{ ...pictureMedia(src, alt || site), url: image, download: image }} onError={onError} /></InMediaGroup>} />;
    return <InMediaGroup><InlinePicture media={pictureMedia(src, alt)} /></InMediaGroup>;
  }
  const file = chatFile(files, path);
  if (file) {
    const media = fileMedia(file, path);
    if (isPicture(media)) return <InMediaGroup><InlinePicture media={{ ...media, name: alt || media.name }} /></InMediaGroup>;
  }
  return <FileLink path={path}>{alt || path}</FileLink>;
}

type Piece = { media: ChatMedia } | { other: HastNode };

/** What one piece of a run is: one of the chat's files or a picture of Perry's, or something that shows as written. */
function pieceOf(piece: HastNode, files: ReadonlyArray<ChatFile>): Piece {
  const props = piece.properties ?? {};
  const target = String((piece.tagName === "img" ? props.src : props.href) ?? "");
  const words = piece.tagName === "img" ? String(props.alt ?? "") : hastText(piece);
  if (!target) return { other: piece };
  const path = filePath(target);
  if (path === null) return piece.tagName === "img" && !pictureSite(target) ? { media: pictureMedia(target, words) } : { other: piece };
  const file = chatFile(files, path);
  if (!file) return { other: piece };
  const media = fileMedia(file, path);
  return { media: piece.tagName === "img" && words ? { ...media, name: words } : media };
}

/**
 * Pictures and file links on lines of their own (media-runs.ts): pictures and clips side by side as one collage (or one
 * tile), sound as a player, a document as a chip; anything Perry can't serve shows as it was written.
 */
function MediaRun({ node }: { node: HastNode }) {
  const files = useContext(ChatFiles);
  // A file shown twice in a run is one tile.
  const pieces = useMemo(() => {
    const seen = new Set<string>();
    return (node.children ?? []).flatMap((paragraph) => runPieces(paragraph) ?? []).map((piece) => pieceOf(piece, files))
      .filter((piece) => !("media" in piece) || (!seen.has(piece.media.key) && Boolean(seen.add(piece.media.key))));
  }, [node, files]);
  const items = useMemo(() => pieces.flatMap((piece) => "media" in piece ? [piece.media] : []), [pieces]);
  const { ref, open } = useMedia<HTMLDivElement>(items);
  const blocks: ReactNode[] = [];
  let tiles: ChatMedia[] = [];
  const flush = () => { if (tiles.length) blocks.push(<Tiles key={`tiles-${blocks.length}`} items={tiles} onOpen={open} />); tiles = []; };
  pieces.forEach((piece, index) => {
    if ("media" in piece && (isPicture(piece.media) || isVideo(piece.media))) { tiles.push(piece.media); return; }
    flush();
    if (!("media" in piece)) {
      const props = piece.other.properties ?? {};
      // Emptied by urlTransform (data:, javascript:): nothing to show.
      if (piece.other.tagName === "img" && !props.src) return;
      blocks.push(<p key={index}>{piece.other.tagName === "img"
        ? <ChatImage src={String(props.src ?? "")} alt={props.alt === undefined ? undefined : String(props.alt)} />
        : <MarkdownLink href={props.href === undefined ? undefined : String(props.href)}>{hastText(piece.other)}</MarkdownLink>}</p>);
    } else if (isAudio(piece.media)) blocks.push(<AudioPlayer key={index} src={piece.media.url} name={piece.media.name} download={piece.media.download} className="w-full sm:w-80" />);
    else blocks.push(<Chip key={index} item={piece.media} onOpen={open} />);
  });
  flush();
  return <div ref={ref} data-media-run={items.length || undefined} className="flex flex-col items-start gap-2">{blocks}</div>;
}

/** A fenced block: its language and a copy button above, the code highlighted when Perry knows the language. */
function Code({ children }: { children: ReactNode }) {
  const language = languageOf(children);
  const code = textOf(children).replace(/\n$/, "");
  const lines = useHighlightedCode(code, language ?? "text");
  return (
    <CodeBlock className="bg-muted/50">
      <CodeBlockHeader>
        <CodeBlockTitle className="font-mono text-xs font-normal text-muted-foreground">{language ?? "text"}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code} aria-label="Copy code" />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent>
        {lines.map((line, index) => <CodeBlockLine key={index}>{line}</CodeBlockLine>)}
      </CodeBlockContent>
    </CodeBlock>
  );
}

/** A fenced block: a visual drawn (visual.tsx), or code. */
function Fence({ children }: { children: ReactNode }) {
  const { streaming = false } = useContext(Options);
  const code = <Code>{children}</Code>;
  if (languageOf(children) !== VISUAL) return code;
  return <Visual fallback={code}><DrawnVisual spec={textOf(children).replace(/\n$/, "")} streaming={streaming} fallback={code} /></Visual>;
}

/**
 * The files a chat can open, by where they are on this computer
 * (dashboard.getChatFiles): a reply's link to one opens it, and a link to any
 * other path is only shown, since nothing would serve it.
 */
export type ChatFile = { path: string; url: string; name?: string; contentType?: string };
export const ChatFiles = createContext<ReadonlyArray<ChatFile>>([]);

/** Perry's own pages (app/(app), and next.config.ts's short ways to them): a link to one stays in the app. */
const PAGES = new Set(["chat", "todos", "projects", "library", "settings", "work", "brain", "notes", "apps", "inbox", "welcome", "pet",
  "keys", "setup", "connectors", "skills", "computer", "activity", "api", "meetings"]);

/**
 * Where a link to a file on this computer points, or null for a web address
 * or one of Perry's pages. A reply names a file as an absolute path, a
 * file:// address, ~/ or a path relative to where it worked, sometimes with
 * the line after it ("app.ts:12", "app.ts#L12").
 */
function filePath(href: string): string | null {
  if (/^file:/i.test(href)) href = href.replace(/^file:\/\/(?:localhost)?/i, "").replace(/^\/([a-zA-Z]:)/, "$1");
  // A scheme has two letters or more; one letter and a colon is a Windows drive.
  else if (/^[a-zA-Z][\w+.-]+:/.test(href) || href.startsWith("#") || href.startsWith("//")) return null;
  else if (href.startsWith("/") && PAGES.has(href.slice(1).split(/[/?#]/)[0]!)) return null;
  try { href = decodeURI(href); } catch { /* a malformed escape: keep the link as written */ }
  return href.replace(/#L?\d+(?:-L?\d+)?$/, "").replace(/:\d+(?::\d+)?$/, "") || null;
}

const slashes = (path: string) => path.replace(/\\/g, "/");

/** The file of the chat's at that path: the same path, or for a relative one, the newest whose path ends with it. */
function chatFile(files: ReadonlyArray<ChatFile>, path: string) {
  const want = slashes(path);
  const exact = files.find((file) => slashes(file.path) === want);
  if (exact || /^(?:[a-zA-Z]:)?\//.test(want)) return exact;
  const tail = `/${want.replace(/^(?:~|\.)?\//, "").replace(/^(?:\.\.\/)+/, "")}`;
  return files.find((file) => slashes(file.path).endsWith(tail));
}

/** Preserve file URLs and Windows drives for registered-file lookup; unsafe web schemes still use the default filter. */
const urlTransform = (url: string) => /^(?:file:|[a-z]:(?:[/\\]|%5c|%2f))/i.test(url) ? url : defaultUrlTransform(url);

type MarkdownNode = { type: string; value?: string; url?: string; children?: MarkdownNode[] };

/** Preserve skill links in user Markdown, without rewriting code or existing links. */
function skillLinks({ skills }: { skills?: ReadonlySet<string> }) {
  return (tree: MarkdownNode) => {
    function visit(node: MarkdownNode) {
      if (!node.children || ["link", "linkReference", "code", "inlineCode", "image", "html"].includes(node.type)) return;
      node.children = node.children.flatMap((child): MarkdownNode[] => {
        if (child.type !== "text" || !child.value || !skills?.size) { visit(child); return [child]; }
        const parts: MarkdownNode[] = [];
        let from = 0;
        for (const match of child.value.matchAll(SKILL_MENTION)) {
          if (!skills.has(match[1])) continue;
          parts.push({ type: "text", value: child.value.slice(from, match.index) });
          parts.push({ type: "link", url: `/apps/skills?skill=${encodeURIComponent(match[1])}`, children: [{ type: "text", value: match[0] }] });
          from = match.index + match[0].length;
        }
        parts.push({ type: "text", value: child.value.slice(from) });
        return parts;
      });
    }
    visit(tree);
  };
}

/** What a message's links need from the message that holds them: its skills, and where a note's link goes. */
type MarkdownOptions = {
  skills?: ReadonlySet<string>;
  /** Where a note's link goes instead, in a window that is not the dashboard's (the pet's). */
  openNote?: (href: string) => void;
};
const Options = createContext<MarkdownOptions & { streaming?: boolean }>({});

/**
 * A link: a skill's mention, one of the owner's notes, a file on this computer, a page of Perry's, or the web. Defined
 * once, here, reading what it needs from context: a renderer made on each render is a new component type on each
 * streamed tick, and React remounted every link, table and code block in the growing block (pingdotgg/t3code#9677).
 */
function MarkdownLink({ node: _node, href, children, ...props }: ComponentProps<"a"> & ExtraProps) {
  const { skills, openNote } = useContext(Options);
  const skill = href?.startsWith("/apps/skills?") ? new URLSearchParams(href.split("?")[1]).get("skill") : null;
  if (href && skill && skills?.has(skill)) return <Tooltip>
    <TooltipTrigger render={<Link href={href} data-skill-mention={skill} aria-label={`$${skill}: the ${skill} skill`} />}
      className="rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary no-underline outline-none [box-decoration-break:clone] hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring/50">
      <PuzzleIcon className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />{children}
    </TooltipTrigger>
    <TooltipContent>The {skill} skill</TooltipContent>
  </Tooltip>;
  if (href?.startsWith("/brain/") || href?.startsWith("/notes/")) return <Link href={href} data-note-link className="inline-flex items-baseline gap-1" onClick={openNote ? (event) => { event.preventDefault(); openNote(href); } : undefined}>
    <FileTextIcon className="size-3.5 self-center" aria-hidden />{children}
  </Link>;
  // Emptied by urlTransform (javascript: and the like): an empty link would open Perry again.
  if (!href) return <span>{children}</span>;
  const path = filePath(href);
  if (path !== null) return <FileLink path={path}>{children}</FileLink>;
  if (href.startsWith("/")) return <Link href={href}>{children}</Link>;
  return <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

const COMPONENTS: Components = {
  a: MarkdownLink,
  img: ({ node: _node, src, alt }) => typeof src === "string" && src ? <ChatImage src={src} alt={alt} /> : null,
  // Only media-runs.ts makes a div: Markdown here has no raw HTML.
  div: ({ node, ...props }) => node?.properties?.dataMediaRun !== undefined ? <InMediaGroup><MediaRun node={node as HastNode} /></InMediaGroup> : <div {...props} />,
  pre: ({ node: _node, children }) => <Fence>{children}</Fence>,
  table: ({ node: _node, ...props }) => <div className="overflow-hidden rounded-lg border"><Table {...props} /></div>,
  thead: ({ node: _node, ...props }) => <TableHeader className="bg-muted/50" {...props} />,
  tbody: ({ node: _node, ...props }) => <TableBody {...props} />,
  tr: ({ node: _node, ...props }) => <TableRow className="hover:bg-transparent" {...props} />,
  th: ({ node: _node, style, ...props }) => <TableHead className="h-9 px-3 font-semibold [overflow-wrap:normal]" style={style} {...props} />,
  td: ({ node: _node, style, ...props }) => <TableCell className="px-3 py-2 align-top whitespace-normal [overflow-wrap:normal]" style={style} {...props} />,
  input: ({ node: _node, type, checked, ...props }) => type === "checkbox"
    ? <Checkbox checked={Boolean(checked)} readOnly tabIndex={-1} className="mr-2 inline-flex align-[-2px]" />
    : <input type={type} checked={checked} {...props} />,
};

type Plugins = NonNullable<RenderOptions["remarkPlugins"]>;
const SAVED: Plugins = [remarkGfm, remarkBreaks];
const REHYPE: NonNullable<RenderOptions["rehypePlugins"]> = [mediaRuns];
const STREAMING: Plugins = [remarkGfm, [streamingMarkdown, { streaming: true }], remarkBreaks];

/** The skills a text can mention: none without a "$", so most texts are kept once whatever skills there are. */
const mentioned = (text: string, skills?: ReadonlySet<string>) => skills?.size && text.includes("$") ? skills : undefined;

/** One parse of `text` into React elements (react-markdown's Markdown is a plain function: no hooks, no state). */
function parse(text: string, skills: ReadonlySet<string> | undefined, streaming: boolean): ReactElement {
  const plugins = streaming ? STREAMING : SAVED;
  return ReactMarkdown({
    children: text, urlTransform, components: COMPONENTS, rehypePlugins: REHYPE,
    remarkPlugins: skills ? [...plugins, [skillLinks, { skills }]] : plugins,
  });
}

/**
 * Finished Markdown, rendered: opening a chat again, loading earlier messages or opening a fold mounts its replies
 * again, and each was parsed again (pingdotgg/t3code#27480). The least recently used goes first, bounded by the source
 * text kept (500,000 characters); a text over a quarter of that is never kept, so one huge reply can't push out the
 * rest. The elements hold no state: what a link or a code block reads (files, skills, highlighting) is read as it renders.
 */
const RENDERED_CHARS = 500_000;
const rendered = new Map<string, { element: ReactElement; chars: number }>();
let renderedChars = 0;

function cachedParse(text: string, skills: ReadonlySet<string> | undefined): ReactElement {
  if (text.length > RENDERED_CHARS / 4) return parse(text, skills, false);
  const key = skills ? `${[...skills].sort().join(" ")}\u0000${text}` : text;
  const hit = rendered.get(key);
  if (hit) {
    rendered.delete(key);
    rendered.set(key, hit);
    return hit.element;
  }
  const element = parse(text, skills, false);
  rendered.set(key, { element, chars: key.length });
  renderedChars += key.length;
  for (const [old, entry] of rendered) {
    if (renderedChars <= RENDERED_CHARS) break;
    rendered.delete(old);
    renderedChars -= entry.chars;
  }
  return element;
}

/** The code blocks in what a parse rendered, highlighted as Code will highlight them (useHighlightedCode), and kept. */
function warmCode(node: ReactNode) {
  if (Array.isArray(node)) { for (const child of node) warmCode(child); return; }
  if (!isValidElement(node)) return;
  const { children } = node.props as { children?: ReactNode };
  if (node.type !== COMPONENTS.pre) { warmCode(children); return; }
  // As Code and useHighlightedCode each drop a last line break, so the same lines are kept under the same key.
  const code = textOf(children).replace(/\n$/, "").replace(/\n$/, "");
  const end = code.lastIndexOf("\n");
  // Only a language that has loaded (loading one is the first block's to do, not the idle page's), and only code the
  // highlighter keeps (keepAhead).
  if (end > 0) readyHighlighter(languageOf(children) ?? "text")?.keepAhead(code.slice(0, end));
}

/**
 * A message's Markdown parsed and its code highlighted ahead, into the same bounded caches its rows read (cachedParse,
 * lib/highlighter.tsx), cut into blocks as Markdown cuts it: the chat calls it while the page is idle for the rows the
 * reader is about to bring into view. A text kept already costs a lookup.
 */
export function warmMarkdown(text: string, skills?: ReadonlySet<string>) {
  for (const block of splitMarkdownBlocks(text) ?? [text]) if (block.length <= RENDERED_CHARS / 4) warmCode(cachedParse(block, mentioned(block, skills)));
}

/**
 * Messages are GitHub-flavoured Markdown, with single line breaks kept as a
 * chat reader expects. Raw HTML stays text, since replies quote web pages and
 * email, and links open in a new tab, except a link to one of the owner's
 * pages (/brain/…, or /notes/… from before Brain), which opens it here. A checklist's boxes and a table are
 * Perry's own, read-only: ticking one would not tell Perry anything.
 */
type MarkdownProps = MarkdownOptions & {
  text: string;
  /** Repair only the live reply's unfinished tail; saved Markdown stays exact. */
  streaming?: boolean;
};

/** One run of Markdown through the parser: the whole message, or one block of a streamed one. */
export const MarkdownSource = memo(function MarkdownSource({ text, openNote, skills, streaming = false }: MarkdownProps) {
  const options = useMemo(() => ({ skills, openNote, streaming }), [skills, openNote, streaming]);
  const used = mentioned(text, skills);
  // Only the live block is repaired, and it changes on every tick: it is the one never kept.
  return <Options.Provider value={options}>{streaming ? parse(text, used, true) : cachedParse(text, used)}</Options.Provider>;
});

/**
 * Markdown is cut into its blocks (markdown-blocks.ts), each parsed on its own: while a reply streams, each tick parses
 * only the last, still growing one, and the finished ones keep what they rendered, so a tick costs the same at 100,000
 * characters as at 100. A saved text is cut the same way, so the reply saved after streaming keeps every block it drew
 * (a parse of only its last one) and a block parsed once is kept (cachedParse) for any message that has it.
 * Each block renders exactly as it would inside the whole text, which is parsed whole where it could not be (footnotes,
 * raw HTML, link definitions).
 */
export const Markdown = memo(function Markdown({ text, openNote, skills, streaming = false }: MarkdownProps) {
  const cache = useRef<BlockCache | null>(null);
  cache.current = growMarkdownBlocks(cache.current, text);
  const blocks = cache.current.blocks;
  return (
    <div className="prose-chat">
      {blocks
        // Blocks only ever change at the end, so an index is a stable key.
        ? blocks.map((block, index) => <MarkdownSource key={index} text={block} skills={skills} openNote={openNote} streaming={streaming && index === blocks.length - 1} />)
        : <MarkdownSource text={text} skills={skills} openNote={openNote} streaming={streaming} />}
    </div>
  );
});
