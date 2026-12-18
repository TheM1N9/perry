# Results: this branch against qa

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

## What is left in the tail

- "Load earlier messages": each click renders and lays out 50 rows of code and tables at once (300 to 550 ms long
  task, `Response.json.then` in the long-animation-frame attribution: the page's answer is rendered synchronously, and
  its layout is forced once by the anchoring that keeps the row being read still). Same on qa.
- Scrolling down, each step of 25 rows mounted back is one task of up to about 200 ms (code highlighting and Markdown
  of rows not in the caches any more). On qa the same scroll was bound by style and layout of 432,000 nodes instead: 20
  frames a second throughout.
- The end of a streamed reply, when the saved message replaces the live one, is one task of 250 to 350 ms.
