# Media viewer and collage

One end-to-end run against a fresh production Perry: temporary `PERRY_HOME`, spare port, the real runner, Grok Build
played by `../engine-acp/fake-agent.ts`, headless Chrome with synthetic input only. The temporary world is deleted.

```bash
pnpm build
F=$(mktemp -d)   # fixtures: six pictures, two clips, a voice memo, a PDF and a zip
c=(steelblue orange seagreen orchid khaki slateblue); i=0
for n in harbour sunset meadow orchid dunes cover; do
  ffmpeg -loglevel error -f lavfi -i "color=c=${c[$i]}:s=1600x1067,drawtext=text='$n':fontsize=140:fontcolor=white:x=(w-tw)/2:y=(h-th)/2" -frames:v 1 $F/$n.jpg; i=$((i+1))
done
ffmpeg -loglevel error -f lavfi -i testsrc2=s=1280x720:r=25:d=6 -f lavfi -i sine=f=440:d=6 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest -movflags +faststart $F/walkthrough.mp4
ffmpeg -loglevel error -f lavfi -i testsrc=s=720x1280:r=25:d=4 -c:v libx264 -pix_fmt yuv420p -movflags +faststart $F/portrait-clip.mp4
ffmpeg -loglevel error -f lavfi -i sine=f=330:d=8 -c:a aac $F/voice-memo.m4a
for n in 1 2 3 4 5 6 7; do   # what Perry makes: a carousel, a deck, a render and its script
  ffmpeg -loglevel error -f lavfi -i "color=c=0x2a9d8f:s=1080x1350,drawtext=text='Carousel $n':fontsize=110:fontcolor=white:x=(w-tw)/2:y=(h-th)/2" -frames:v 1 $F/carousel-$n.png
  ffmpeg -loglevel error -f lavfi -i "color=c=0x264653:s=1920x1080,drawtext=text='Slide $n':fontsize=150:fontcolor=white:x=(w-tw)/2:y=(h-th)/2" -frames:v 1 $F/slide-$n.png
done
ffmpeg -loglevel error -f lavfi -i mandelbrot=s=1280x720:r=25 -t 5 -c:v libx264 -pix_fmt yuv420p -movflags +faststart $F/render.mp4
printf '# Walkthrough narration\n\n1. Open the dashboard.\n' > $F/script.md
# report.pdf: any one-page PDF; project-files.zip: any zip
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/media-viewer/run.ts $F artifacts/media-viewer
```

It sends five messages from the owner (5 pictures + 2 clips, 1 picture, a voice memo, a PDF, a zip), then at 1280 px and 390 px, in
light and dark, checks and photographs:

- `1-collage`: the seven files make one 2×2 collage whose last tile says `+3`, and no "Preview" text buttons are left;
- `2-viewer-image`: a tile opens the viewer at `1 / 7`;
- `3-viewer-video-playing`: → five times reaches the clip, which plays; → again plays the next clip and nothing else (the one left behind stopped); Esc closes,
  nothing plays, and focus is back on the tile;
- `4-document`: the zip shows its icon, name and one Download button;
- `4b-audio-pdf-inline`, `4c-viewer-pdf`: the voice memo plays inline; the PDF opens in the viewer;
- `5-files-panel`, `6-files-viewer`: Files thumbnails are icons, not words; the viewer shows `n / total`, walks the listed files with ←/→ and
  shows where the file came from as one line;
- `7-library-viewer`: a Library tile opens the same viewer.

Then Perry's own media, in a second chat. Three turns are claimed and finished through the runner's own calls
(`codex:claimTurn`, `codex:traceTurn`, `codex:finishTurn`, as runner/index.ts makes them), with the runner stopped so it
doesn't take them first: the files sit in a folder Perry wrote, linked by file-change steps or returned with the turn.

- `8-perry-markdown-collage`, `9-perry-markdown-viewer`: a reply whose words hold seven pictures in a row shows one
  collage with `+3`; it opens at `1 / 7` and → walks to `7 / 7`; the tiles' pictures are not fetched again;
- `10-perry-video-tile`, `11-perry-video-viewer`: a generated video linked on its own line is a tile with its first
  frame and length; it opens playing at `1 / 2`, and → reaches the script linked in the sentence after it;
- `12-perry-attachments-collage`, `13-perry-attachments-viewer`: a reply carrying seven slides and the video shows one
  collage of eight; → walks to the video, which plays;
- `14-perry-files-panel`: the Files panel shows Perry's pictures and the video's poster, no words.

`noListenerOrDialogLeft` then opens, walks and closes the viewer 60 times: keydown listeners on `document` and open
dialogs must not grow, and the second 30 rounds must not grow the heap by more than 1 MB, nor DOM nodes or listeners past
what the first 30 settled at beyond the chat's own swing between samples (400 nodes, 60 listeners, seen both ways). It records the time from a tap to the picture on screen. `result.json` holds every check.

Only 8 representative screenshots are committed, to keep the repo light. `run.ts` regenerates all 64 (desktop/phone × light/dark).
