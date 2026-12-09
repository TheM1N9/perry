/**
 * A streamed reply cut into the Markdown blocks it is made of, so only the last one, the one still growing, is parsed
 * again on each tick and the finished ones keep what they rendered. Adapted from T3 Code's markdownStreamBlocks.ts (MIT):
 * a cut is made only at a blank line that closes every open block, so each piece renders exactly as it would inside
 * the whole text. Perry gives headings no ids, so T3's heading-slug bookkeeping is left out.
 */

// Footnotes, raw HTML blocks (an HTML comment or <pre> runs on past blank lines) and display math tie blocks together.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:<[A-Za-z!?/]|:::|\$\$|\\\[)|\[\^/m;
// A link definition applies document-wide, even inside a quote or list item.
const REFERENCE_DEFINITION = /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m;
// A backtick fence's info string cannot hold a backtick, so "```a``` is inline" is a code span.
const FENCE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
const BLANK = /^[ \t]*$/;
// After a blank line these still continue the block before: a list item, or indented content.
const CONTINUATION = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

/** The blocks of `text`, or null when it uses syntax that spans blocks and has to be parsed whole. */
export function splitMarkdownBlocks(text: string): string[] | null {
  if (text.startsWith("﻿") || text.includes("\r") || DOCUMENT_WIDE_SYNTAX.test(text) || REFERENCE_DEFINITION.test(text)) return null;
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlank = false;
  for (const line of text.split("\n")) {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // A line left of an indented fence may end the list item holding it, which is not tracked: the rest is one block.
      if (/\S/.test(line.slice(0, fenceIndent))) break;
      if (opener && opener[0] === fence[0] && opener.length >= fence.length && BLANK.test(line.slice(line.indexOf(opener) + opener.length))) fence = null;
    } else if (BLANK.test(line)) {
      afterBlank = true;
    } else {
      // A last line still arriving as bare digits ("1" before ". item") may yet continue a list, so it is not cut at.
      // Any other start already shows whether it continues; holding every last line back would re-render the block
      // before each new paragraph on every tick, since a paragraph is one line.
      const listNumberSoFar = lineStart + line.length >= text.length && /^\d{1,9}$/.test(line);
      if (afterBlank && lineStart > blockStart && !CONTINUATION.test(line) && !listNumberSoFar) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlank = false;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}

export type BlockCache = { text: string; blocks: string[] | null };

/**
 * The blocks of a text that grows at its end, rescanning only from the start of the last block: a block before it is
 * closed by the blank line after it and what follows, so what is appended cannot change it. Anything else (a retried
 * reply, a shorter text) is scanned whole. O(appended + last block) per tick instead of O(text).
 */
export function growMarkdownBlocks(previous: BlockCache | null, text: string): BlockCache {
  if (!previous?.blocks || previous.blocks.length < 2 || text.length < previous.text.length || !text.startsWith(previous.text)) {
    return { text, blocks: splitMarkdownBlocks(text) };
  }
  const settled = previous.blocks.slice(0, -1);
  const from = previous.text.length - previous.blocks.at(-1)!.length;
  const tail = splitMarkdownBlocks(text.slice(from));
  return { text, blocks: tail ? [...settled, ...tail] : null };
}
