# Results

## The three moments #765 left slow (`steps-*` against `qa-*`)

`qa-1` to `qa-3` are `qa` at 85e323c4, `steps-1` to `steps-3` this change on top of it, both production builds, run
alternately on the same Mac (shared with two other agents: load average 5 to 11 during the runs), 2,000 seeded messages,
the 40,000-character reply in 40-character chunks, four more replies as long, and the reply with three pictures.
`qa-*` exit 1 on the three new checks (the row kept, one collage, the viewer kept open).

Read the long animation frames (LoAF) for "no frame over 50 ms": the frame gap is quantized to the display, which
headless Chrome ran at 60 Hz here, at 30 Hz in earlier runs. All three runs pooled:

| moment | runs | qa: moments with a frame over 50 ms | qa: its p50 / p99 / max | this change: moments with a frame over 50 ms | its p99 / max |
|---|---|---:|---:|---:|---:|
| "Load earlier messages" | 88 / 118 | 88 of 88 | 91 / 138 / 138 ms | 4 of 118 | 56 / 61 ms |
| a step of rows on the way down | 151 / 194 | 47 of 151 | (p50 none) / 84 / 84 ms | 1 of 194 | none / 87 ms |
| the live reply handed over to the saved one | 18 / 18 | 15 of 18 | 66 / 100 / 100 ms | 2 of 18 | 170 / 170 ms (one, the first hand-over of steps-1, load 8.7) |

`steps-final` is the final code (after the review's fixes: a step frame left over is cancelled, a row counts as 200
characters at least, the warm-up highlights exactly what a block will, and rows stepped in while the page ahead is on its
way are held still at once): no moment with a frame over 50 ms in any of the three (39, 63 and 6 of them), streaming
p99 16.8 ms, 36 renders per tick, heap at the top 65.5 MB. It also checks that the row being read stays where it was
60 ms after each "Load earlier messages" (a check added with that fix, so not in the six runs above): it holds on every
click here; a 1,000-message run of `qa` had one click of 18 where it moved 16,000 px.

The scroll up through all 2,000 messages had 29 to 35 long tasks (max 77 to 109 ms) on `qa`, none on this change; the
scroll down 0 to 10 (max 67 ms), none.

Where the time went on `qa` (CPU profiles of a `--no-mangling` build and Chrome traces, `SPEED_PROFILE`, `SPEED_TRACE`):

- **"Load earlier messages"**: one task mounting 50 rows: Shiki highlighting 19% of it, Markdown parsing 8%, the layout
  forced by keeping the row being read still (restorePagination) 17%, style recalculation 22%, the minimap's refresh 12%,
  the rest React's render and commit. The page itself arrived as the whole list again (one paginated query that grows)
  and every message was serialized (`useStableRecords`) to find what changed.
- **A step down (25 rows)**: the forced layout 26%, style 25%, highlighting 11% (rows evicted from the caches), parsing 4%.
- **The hand-over**: style recalculation 68%: the saved reply was a new row, so a 40,000-character reply (5,500
  elements) was built again and restyled, parsed again as one piece, and its code highlighted again.

What changed:

- **One row from first word to saved** (`ReplyRow`, message.tsx): the live reply and the saved reply are the same
  component under the same key (the turn's first run, chat-screen.tsx), in the same places of the same parents, so the
  DOM, the highlighted code and the media viewer stay. Saved Markdown is cut into the same blocks as the streamed one
  (markdown.tsx), so only the last block is parsed again. Nothing that restyles a whole reply changes at the hand-over: the
  row's classes stay the same and its footer is there (hidden) while it streams, since adding a child or changing a class
  restyled all 5,500 elements (30 to 60 ms). The row is grouped as `reply`, not `message`: the page's
  `group-has-*/message` rules made every node added to a streaming reply restyle all of it (a `:has()` over every
  descendant, 30 ms a block near 40,000 characters, seen in an invalidation trace).
- **Pictures in a row stay one collage while streaming** (markdown-blocks.ts): no cut is made between two lines of only
  pictures and links, and the block before the last is scanned again while it ends in one.
- **Rows come in steps of about 1,500 characters a frame**, above the window ("Load earlier", a page arriving) and below
  it, with the row being read kept still at each step; a page arriving mounts none in its own frame. A reply mounted above
  the view starts with `content-visibility: auto`, so it costs no style, layout or paint until it comes near.
- **Work done ahead while idle**: "Load earlier" asks for one page more than it shows, and the 40 rows nearest the window
  on either side are parsed and highlighted into the existing bounded caches (`warmMarkdown`, 500,000 and 200,000
  characters) in idle callbacks.
- `useStableRecords` compares field by field instead of serializing every record.

Kept from #765: streaming p99 16.8 ms in every run, 35 to 37 renders per streamed tick (38 to 39 on `qa`), 0.42 row
renders per tick, following the end, 150 rows back at the end, no jump while scrolling either way.

Memory: heap at the top 64.2 → 65.5 MB, back at the end 47.2 → 49.1 MB, after the 40,000-character reply 54.8 → 60.2
MB. Heap snapshots of a 20-message chat after that reply: 48.0 → 49.7 MB, mostly fibers (+8,300): the saved reply is
the tree that was updated while it streamed, and React keeps a second copy of each fiber that re-rendered; it goes with
the row. The parse cache holds blocks instead of whole messages, under the same 500,000-character bound.

Still slow, not fixed here:

- A page that arrives after the reader has already reached the top of what is loaded (faster than the server answers the
  whole list again) is mounted cold, in steps: the four "Load earlier" frames of 51 to 61 ms in `steps-1`.
- The first hand-over after reading the whole chat once took 170 ms in one run of three (load 8.7); the other 17 were
  under 50 ms or at 73 ms. Not reproduced under a profiler.
- Typing into the composer in a long chat: an input event of the harness's `type` ran 60 to 140 ms, 25 to 67 ms of it a
  forced style recalculation (seen in the hand-over traces; outside the three moments, not looked into).

| | qa-1 | qa-2 | qa-3 | steps-1 | steps-2 | steps-3 |
|---|---:|---:|---:|---:|---:|---:|
| Load earlier: count | 28 | 30 | 30 | 40 | 39 | 39 |
| Load earlier: frame gap p50 ms | 83.4 | 83.3 | 83.3 | 33.3 | 33.3 | 33.3 |
| Load earlier: frame gap p99 ms | 133.3 | 100.1 | 116.7 | 50 | 33.4 | 33.4 |
| Load earlier: frame gap max ms | 133.3 | 100.1 | 116.7 | 50 | 33.4 | 33.4 |
| Load earlier: over 50 ms | 27 | 29 | 28 | 0 | 0 | 0 |
| Load earlier: with a long animation frame (>50 ms) | 28 | 30 | 30 | 4 | 0 | 0 |
| Load earlier: long animation frame p99 ms | 137.9 | 103.4 | 118.7 | 60.6 | 0 | 0 |
| Load earlier: long animation frame max ms | 137.9 | 103.4 | 118.7 | 60.6 | 0 | 0 |
| step down: count | 51 | 47 | 53 | 61 | 71 | 62 |
| step down: frame gap p50 ms | 33.3 | 33.3 | 33.4 | 16.8 | 33.3 | 16.8 |
| step down: frame gap p99 ms | 66.7 | 50.1 | 66.7 | 83.3 | 50 | 33.4 |
| step down: frame gap max ms | 66.7 | 50.1 | 66.7 | 83.3 | 50 | 33.4 |
| step down: over 50 ms | 3 | 2 | 9 | 1 | 0 | 0 |
| step down: with a long animation frame (>50 ms) | 13 | 3 | 31 | 1 | 0 | 0 |
| step down: long animation frame p99 ms | 79 | 53.6 | 83.6 | 86.8 | 0 | 0 |
| step down: long animation frame max ms | 79 | 53.6 | 83.6 | 86.8 | 0 | 0 |
| hand-over: count | 6 | 6 | 6 | 6 | 6 | 6 |
| hand-over: frame gap p50 ms | 50 | 66.6 | 50 | 16.8 | 16.7 | 16.8 |
| hand-over: frame gap p99 ms | 100.1 | 66.7 | 100.1 | 166.6 | 33.4 | 16.8 |
| hand-over: frame gap max ms | 100.1 | 66.7 | 100.1 | 166.6 | 33.4 | 16.8 |
| hand-over: over 50 ms | 2 | 3 | 2 | 1 | 0 | 0 |
| hand-over: with a long animation frame (>50 ms) | 5 | 5 | 5 | 1 | 1 | 0 |
| hand-over: long animation frame p99 ms | 99.5 | 91.7 | 90.9 | 169.8 | 73.3 | 0 |
| hand-over: long animation frame max ms | 99.5 | 91.7 | 90.9 | 169.8 | 73.3 | 0 |
| open: ms to rows | 602 | 605 | 641 | 649 | 602 | 606 |
| open: long tasks | 1 | 1 | 2 | 2 | 1 | 1 |
| open: long task max ms | 72 | 71 | 67 | 67 | 63 | 54 |
| scroll up 2,000: frame p50 ms | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 |
| scroll up 2,000: frame p95 ms | 16.8 | 16.8 | 16.8 | 33.3 | 33.3 | 16.8 |
| scroll up 2,000: frame p99 ms | 83.4 | 83.3 | 83.4 | 33.4 | 33.4 | 33.4 |
| scroll up 2,000: frame max ms | 133.3 | 100.1 | 116.7 | 83.3 | 33.4 | 33.4 |
| scroll up 2,000: frames over 33 ms | 39 | 39 | 40 | 20 | 17 | 9 |
| scroll up 2,000: frames | 1158 | 1179 | 1192 | 1457 | 1433 | 1499 |
| scroll up 2,000: long tasks (>50 ms) | 29 | 29 | 35 | 0 | 0 | 0 |
| scroll up 2,000: long task max ms | 109 | 77 | 106 | 0 | 0 | 0 |
| scroll up 2,000: long task total ms | 2217 | 1966 | 2464 | 0 | 0 | 0 |
| scroll up 2,000: LoAF blocking ms | 1117 | 764 | 1148 | 0 | 0 | 0 |
| scroll up: seconds | 22.5 | 22.5 | 23 | 26.2 | 25.5 | 26.4 |
| top of chat: rows mounted | 250 | 250 | 250 | 250 | 250 | 250 |
| top of chat: DOM nodes | 54306 | 54306 | 54306 | 53910 | 53910 | 53910 |
| top of chat: heap MB | 64.2 | 64.2 | 64.1 | 65.5 | 65.5 | 65.5 |
| scroll down: frame p50 ms | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 |
| scroll down: frame p95 ms | 16.8 | 16.8 | 16.8 | 16.7 | 33.3 | 16.8 |
| scroll down: frame p99 ms | 33.4 | 33.4 | 50 | 16.8 | 33.4 | 16.8 |
| scroll down: frame max ms | 66.7 | 50.1 | 66.7 | 83.3 | 50 | 33.4 |
| scroll down: frames over 33 ms | 18 | 14 | 38 | 2 | 39 | 2 |
| scroll down: frames | 1370 | 1376 | 1430 | 1334 | 1434 | 1335 |
| scroll down: long tasks (>50 ms) | 3 | 0 | 10 | 0 | 0 | 0 |
| scroll down: long task max ms | 62 | 0 | 67 | 0 | 0 | 0 |
| scroll down: long task total ms | 181 | 0 | 546 | 0 | 0 | 0 |
| scroll down: LoAF blocking ms | 51 | 0 | 103 | 0 | 0 | 0 |
| back at end: rows mounted | 150 | 150 | 150 | 150 | 150 | 150 |
| back at end: DOM nodes | 32684 | 32684 | 32684 | 32496 | 32496 | 32496 |
| back at end: heap MB | 47.2 | 47.2 | 47.2 | 49.1 | 49.1 | 49.1 |
| stream: frame p50 ms | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 |
| stream: frame p95 ms | 16.7 | 16.8 | 16.7 | 16.8 | 16.8 | 16.8 |
| stream: frame p99 ms | 16.8 | 16.8 | 16.8 | 16.8 | 16.8 | 16.8 |
| stream: frame max ms | 100.1 | 66.6 | 50 | 133.3 | 50 | 50 |
| stream: frames over 33 ms | 2 | 1 | 2 | 3 | 1 | 1 |
| stream: frames | 1349 | 2006 | 1499 | 1952 | 1598 | 1499 |
| stream: long tasks (>50 ms) | 1 | 1 | 1 | 0 | 1 | 1 |
| stream: long task max ms | 79 | 67 | 66 | 0 | 60 | 62 |
| stream: long task total ms | 79 | 67 | 66 | 0 | 60 | 62 |
| stream: LoAF blocking ms | 39 | 24 | 0 | 0 | 15 | 19 |
| stream: commits/tick | 1.14 | 1.15 | 1.15 | 1.15 | 1.13 | 1.13 |
| stream: renders/tick | 38.8 | 38.7 | 38.4 | 36.7 | 35.4 | 35.8 |
| stream: row renders/tick | 0.42 | 0.41 | 0.42 | 0.42 | 0.41 | 0.42 |
| stream: renders/chunk | 28.37 | 29.27 | 28.33 | 27.01 | 26.85 | 26.36 |
| stream: script ms/tick | 1.55 | 1.74 | 1.65 | 1.79 | 1.42 | 1.96 |
| after stream: heap MB | 54.8 | 54.9 | 54.8 | 60.2 | 60.2 | 60.2 |
| after stream: DOM nodes | 42837 | 42837 | 42837 | 42313 | 42313 | 42313 |


## #765: the row window (`before-*` against `after-*`)

Same machine (shared with other agents' builds and browsers, so times move between runs; counts do not), runs
alternated: before-2, after-2, before-3, after-3 with the two production builds swapped in turn, then after-4 to after-9 on
later commits of the branch (after-4: the window sized from rows loaded; after-5 and after-6: the window anchored on a
message id; after-7: overflow anchored by id too, touch kept following; after-9: the final code; none of them changes what is mounted in these runs) (after-5's single 611 ms stream task came with the machine's load rising; its long-animation-frame
scripts total 153 ms of blocking, and after-6 right after it has its longest stream frame back at 133 ms and 109 ms of
blocking). 2,000 seeded messages (code in three languages, tables, lists), 40,000-character streamed reply in
40-character chunks, wheel steps of 1,000 px, headless Chrome 1280×800.

`before-*` exit 1: on qa the chat never follows its end again after wheeling back down (the three FAIL checks), which
also kept all 2,000 rows mounted for the stream that followed.

| | before-2 | before-3 | after-2 | after-3 | after-4 | after-5 | after-6 | after-7 | after-9 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| open: ms to rows | 1245 | 884 | 884 | 920 | 1011 | 859 | 1085 | 848 | 839 |
| open: long tasks | 3 | 2 | 2 | 3 | 2 | 3 | 4 | 2 | 3 |
| open: long task max ms | 407 | 286 | 276 | 333 | 319 | 309 | 307 | 253 | 276 |
| scroll up 2,000: frame p50 ms | 33.3 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 |
| scroll up 2,000: frame p95 ms | 133.3 | 83.2 | 33.4 | 66.7 | 49.9 | 33.4 | 33.4 | 33.4 | 50 |
| scroll up 2,000: frame p99 ms | 666.7 | 416.7 | 299.9 | 383.3 | 316.7 | 283.3 | 349.9 | 316.6 | 300 |
| scroll up 2,000: frame max ms | 2033.3 | 1366.6 | 616.6 | 950 | 549.9 | 433.4 | 500 | 366.6 | 450 |
| scroll up 2,000: frames over 33 ms | 747 | 455 | 63 | 176 | 72 | 63 | 64 | 55 | 74 |
| scroll up 2,000: frames | 2016 | 1867 | 1037 | 1366 | 1158 | 1043 | 1097 | 1054 | 1094 |
| scroll up 2,000: long tasks (>50 ms) | 191 | 114 | 61 | 82 | 58 | 58 | 57 | 57 | 58 |
| scroll up 2,000: long task max ms | 597 | 391 | 554 | 807 | 522 | 393 | 414 | 352 | 300 |
| scroll up 2,000: long task total ms | 27765 | 16703 | 10949 | 16612 | 11931 | 10584 | 12722 | 11039 | 11224 |
| scroll up 2,000: LoAF blocking ms | 18206 | 11876 | 8978 | 13496 | 10111 | 8743 | 10930 | 9288 | 9393 |
| scroll up: seconds | 122.2 | 78.2 | 29.2 | 45.2 | 32.9 | 28.9 | 32.1 | 29.4 | 30.8 |
| top of chat: rows mounted | 2000 | 2000 | 250 | 250 | 250 | 250 | 250 | 250 | 250 |
| top of chat: DOM nodes | 432100 | 432100 | 54269 | 54269 | 54269 | 54269 | 54269 | 54269 | 54269 |
| top of chat: heap MB | 305.8 | 305.7 | 63.7 | 63.7 | 63.7 | 63.6 | 63.7 | 63.6 | 63.6 |
| scroll down: frame p50 ms | 50 | 50 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 |
| scroll down: frame p95 ms | 599.9 | 616.6 | 33.4 | 33.4 | 33.4 | 33.4 | 33.4 | 33.4 | 33.4 |
| scroll down: frame p99 ms | 816.6 | 866.6 | 166.7 | 150 | 166.6 | 150 | 166.7 | 150.1 | 150 |
| scroll down: frame max ms | 1049.9 | 1316.5 | 233.3 | 199.9 | 250 | 216.6 | 266.6 | 200 | 233.3 |
| scroll down: frames over 33 ms | 1236 | 1272 | 88 | 88 | 106 | 85 | 98 | 93 | 88 |
| scroll down: frames | 2037 | 2038 | 1814 | 1750 | 1932 | 1756 | 1804 | 1777 | 1701 |
| scroll down: long tasks (>50 ms) | 199 | 235 | 77 | 74 | 82 | 74 | 80 | 75 | 70 |
| scroll down: long task max ms | 142 | 191 | 195 | 167 | 225 | 195 | 208 | 179 | 212 |
| scroll down: long task total ms | 12294 | 14397 | 8853 | 7835 | 9400 | 8013 | 9176 | 8426 | 7723 |
| scroll down: LoAF blocking ms | 361 | 373 | 5914 | 4878 | 6234 | 5116 | 6056 | 5471 | 4802 |
| back at end: rows mounted | 2000 | 2000 | 150 | 150 | 150 | 150 | 150 | 150 | 150 |
| back at end: DOM nodes | 432100 | 432100 | 32597 | 32597 | 32597 | 32597 | 32597 | 32597 | 32597 |
| back at end: heap MB | 304.6 | 304.6 | 47.1 | 47.2 | 47.2 | 47.1 | 47.1 | 47.1 | 47.1 |
| stream: frame p50 ms | 66.6 | 50 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 | 16.7 |
| stream: frame p95 ms | 183.3 | 116.7 | 16.8 | 16.7 | 16.8 | 33.3 | 16.8 | 16.8 | 16.8 |
| stream: frame p99 ms | 433.3 | 333.4 | 16.8 | 16.8 | 33.3 | 50 | 16.8 | 16.8 | 16.8 |
| stream: frame max ms | 2099.9 | 1583.3 | 116.6 | 116.6 | 100.1 | 650 | 133.3 | 266.6 | 100 |
| stream: frames over 33 ms | 192 | 231 | 4 | 2 | 7 | 25 | 2 | 3 | 2 |
| stream: frames | 295 | 398 | 1292 | 1299 | 1302 | 1241 | 1290 | 1299 | 1294 |
| stream: long tasks (>50 ms) | 150 | 163 | 2 | 2 | 2 | 5 | 4 | 2 | 2 |
| stream: long task max ms | 1856 | 1418 | 260 | 246 | 347 | 611 | 230 | 236 | 249 |
| stream: long task total ms | 16731 | 14474 | 351 | 348 | 432 | 911 | 471 | 360 | 334 |
| stream: LoAF blocking ms | 5985 | 3856 | 56 | 68 | 49 | 153 | 109 | 301 | 47 |
| stream: commits/tick | 1.39 | 1.35 | 1.15 | 1.16 | 1.15 | 1.15 | 1.14 | 1.14 | 1.15 |
| stream: renders/tick | 659.2 | 526.3 | 37.7 | 37.6 | 36.6 | 38.2 | 36.5 | 36.9 | 37.5 |
| stream: row renders/tick | 24.13 | 19.17 | 0.44 | 0.44 | 0.44 | 0.45 | 0.43 | 0.43 | 0.44 |
| stream: renders/chunk | 109.42 | 109.99 | 26.44 | 26.35 | 25.91 | 25.89 | 25.92 | 26.45 | 26.41 |
| stream: script ms/tick | 27.71 | 20.87 | 3.04 | 2.96 | 3.53 | 3.75 | 3.22 | 2.81 | 2.83 |
| after stream: heap MB | 362.1 | 362.1 | 54.3 | 54.3 | 54.3 | 54.2 | 54.3 | 54.3 | 54.3 |
| after stream: DOM nodes | 442629 | 442629 | 42750 | 42750 | 42750 | 42750 | 42750 | 42750 | 42750 |

### What it left in the tail (the three moments, addressed above)

- "Load earlier messages": each click renders and lays out 50 rows of code and tables at once (300 to 550 ms long
  task, `Response.json.then` in the long-animation-frame attribution: the page's answer is rendered synchronously, and
  its layout is forced once by the anchoring that keeps the row being read still). Same on qa.
- Scrolling down, each step of 25 rows mounted back is one task of up to about 200 ms (code highlighting and Markdown
  of rows not in the caches any more). On qa the same scroll was bound by style and layout of 432,000 nodes instead: 20
  frames a second throughout.
- The end of a streamed reply, when the saved message replaces the live one, is one task of 250 to 350 ms.
