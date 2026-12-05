/**
 * The streamed reply's block-by-block render (markdown-blocks.ts, markdown.tsx) against one parse of the whole text:
 * the same HTML at every cut point of a long Markdown reply and of the cases that tie blocks together, and the parse
 * and render work one tick costs at 100,000 characters both ways. Run by run.ts, or alone:
 *   bun artifacts/ux-chat/markdown-parity.tsx
 */
import { renderToStaticMarkup } from "react-dom/server";
import { growMarkdownBlocks, splitMarkdownBlocks, type BlockCache } from "../../components/dashboard/chat/markdown-blocks";
import { Markdown, MarkdownSource } from "../../components/dashboard/chat/markdown";

/** The fake agent's MARKDOWN reply (engine-acp/fake-agent.ts), the same text the browser check streams. */
export function markdownReply(target: number) {
  const part = (n: number) => `## Part ${n}\n\nThis paragraph explains part ${n} with **bold words**, \`inline code\` and a [link](https://example.com/${n}). `
    + `It runs long enough to wrap across the column a few times, so the page has real lines to set, the way a model's answer does.\n\n`
    + `- first point of part ${n}\n- second point, with *emphasis*\n- third point\n\n`
    + `\`\`\`ts\nfunction part${n}(input: string) {\n  return input.split("").reverse().join("");\n}\n\`\`\`\n\n`
    + `| Column | Value |\n| --- | --- |\n| part | ${n} |\n| size | ${n * 7} |\n\n`;
  let body = "";
  for (let n = 1; body.length < target; n++) body += part(n);
  return body.slice(0, target);
}

/** Texts whose blocks lean on each other: each must either split exactly or fall back to one parse. */
const TRICKY = [
  "- one\n\n- two\n\n  still two\n\n- three\n\nAfter the list.",
  "1. first\n\n2. second\n\n10. tenth\n\nDone.",
  "```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter code.",
  "~~~\nfenced\n\n~~~\n\nnext",
  "    indented code\n\n    more indented\n\nparagraph",
  "> quoted\n\n> second quote\n\nplain",
  "Title\n=====\n\nSub\n---\n\ntext\n\n---\n\nafter rule",
  "| a | b |\n| - | - |\n| 1 | 2 |\n\n| c |\n| - |\n| 3 |",
  "See [the link][ref].\n\n[ref]: https://example.com",
  "A footnote[^1].\n\n[^1]: The note.",
  "<!-- a comment\n\nstill the comment -->\n\nafter",
  "- item\n\n  ```\n  code in item\n\n  more\n  ```\n\n- next item",
  "**bold that\n\nbreaks** across",
  "Line one\nline two\n\n\n\nfar below",
  "- [ ] task\n- [x] done\n\nend",
  "text with trailing spaces  \nnext line\n\n# Heading\n\npara",
];

// React's generated ids (a checkbox's) count up per render, so they differ between any two renders.
const html = (node: React.ReactElement) => renderToStaticMarkup(node).replace(/>\s+</g, "><").replace(/(id="[^"]*?)_R_[^"]*"/g, '$1"').trim();

export function parity() {
  const failures: Array<{ text: string; whole: string; blocks: string }> = [];
  let compared = 0;
  let mismatches = 0;
  const compare = (text: string) => {
    compared++;
    // The streamed render, cut into blocks, against one parse of the same text with the same streaming repair.
    const blocks = html(<Markdown text={text} streaming />);
    const whole = html(<div className="prose-chat"><MarkdownSource text={text} streaming /></div>);
    if (blocks !== whole) mismatches++;
    if (blocks !== whole && failures.length < 5) failures.push({ text: text.slice(-400), whole: whole.slice(-600), blocks: blocks.slice(-600) });
  };
  for (const text of TRICKY) for (let cut = 1; cut <= text.length; cut++) compare(text.slice(0, cut));
  const long = markdownReply(20_000);
  for (let cut = 97; cut <= long.length; cut += 97) compare(long.slice(0, cut));
  compare(long);
  // Growing text through the incremental cache cuts where a whole scan does: the long reply 50 characters at a time,
  // and each tricky case one at a time, so a cut made before a line shows what it is ("2" before ". second") is caught.
  let cacheMismatches = 0;
  const grow = (text: string, step: number) => {
    let cache: BlockCache | null = null;
    for (let cut = step; cut <= text.length; cut += step) {
      cache = growMarkdownBlocks(cache, text.slice(0, cut));
      if (JSON.stringify(cache.blocks) !== JSON.stringify(splitMarkdownBlocks(text.slice(0, cut)))) cacheMismatches++;
    }
  };
  grow(long, 50);
  for (const text of TRICKY) grow(text, 1);
  return { compared, mismatches, failures, cacheMismatches };
}

/** One tick's parse and render at 100,000 characters: the whole reply (before) and the incremental path (after). */
export function tickCost(size = 100_000) {
  const text = markdownReply(size);
  const time = (run: () => void, times: number) => {
    run();
    const started = performance.now();
    for (let i = 0; i < times; i++) run();
    return (performance.now() - started) / times;
  };
  const before = time(() => renderToStaticMarkup(<MarkdownSource text={text} streaming />), 5);
  let cache: BlockCache | null = growMarkdownBlocks(null, text.slice(0, size - 250));
  let step = 0;
  const after = time(() => {
    // A tick appends a chunk: rescan from the last block, then parse and render only that block.
    const next = text.slice(0, size - 250 + (++step % 250));
    cache = growMarkdownBlocks(cache, next);
    renderToStaticMarkup(<MarkdownSource text={cache.blocks!.at(-1)!} streaming />);
  }, 200);
  return { size, beforeMs: Number(before.toFixed(2)), afterMs: Number(after.toFixed(3)), blocks: cache!.blocks!.length };
}

if (import.meta.main) {
  const result = { parity: parity(), tick: tickCost() };
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.parity.mismatches === 0 && result.parity.cacheMismatches === 0 ? 0 : 1);
}
