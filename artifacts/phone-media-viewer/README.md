# The phone's media viewer, end to end

How the iPhone app shows photos, videos, sounds and documents: a message's photos and videos as one collage, one
full-screen viewer (swipe between them, swipe down to put it away, pinch or double-tap to zoom, video with the phone's
own controls, Share with Save Image and Save Video), sounds played in place, documents in Quick Look, the Library's
photos and videos in the same viewer. Perry's own media counts the same: pictures and links in its replies to files it
made (a run of slides as one collage, a video alone on its line as a tile) and what it attaches.

## Run it

```bash
pnpm build                                     # Perry's production build, at the repository root
bun artifacts/phone-media-viewer/seed.ts /tmp/pmv-out
```

`seed.ts` starts a throwaway Perry (its own `PERRY_HOME`, a free port) with its runner and the fake Grok agent (no
model is called), makes the files with ffmpeg and sends them:

- **Weekend trip**, the owner's: five photos and two videos in one message, one photo alone, a sound, a PDF and a zip.
- **Launch carousel**, Perry's: a reply with seven slides in a row, one with a generated video linked alone on its
  line (and a sound and a PDF linked in its words), and one with two attachments.

It prints the address and a pairing code and runs until stopped (Ctrl-C deletes its files and home).

Then, on the iOS Simulator with the app's development build installed and Metro running, through the T3 device tools
(`agent-device`):

1. Pair: open `perry://pair?v=1&c=<code>&u=<address>` and accept.
2. Open `perry://chat/<chat>` (in `/tmp/pmv-out/seed.json`) and take each screenshot below, in light and then dark
   (`agent-device settings appearance dark`).
3. For the swipe-down, record the screen while a slow `gesture path` drags the photo down and back, and keep a frame
   from the middle.

## What is checked, and the screenshot for it

| What could go wrong | Screenshot |
| --- | --- |
| Several photos and videos as a stack of full-width pictures, not a collage | `*-collage.png` (four tiles, "+4" on the last) |
| The viewer isn't full screen, or says more than the name and "2 / 5" | `*-viewer.png` |
| Swiping doesn't page, a quick swipe counts as a tap, a video doesn't play, or its controls sit under the bar | `*-video.png`, `light-video-controls.png` |
| The photo doesn't follow the finger down, or the chat doesn't show through as it goes | `*-dismiss.png` |
| A document has nothing to open it, or a sound can't be played where it is | `*-chat-files.png`, `*-document-*.png`, `light-audio-playing.png` |
| Share has no Save Video or Save Image | `light-share-sheet.png` |
| The Library shows a video as a word, or opens photos one page at a time | `*-library.png`, `*-library-viewer.png`, `*-file-video.png` |
| Perry's slides show as seven pictures down the page, its video link as words, its attachments apart from the rest | `*-perry-carousel.png`, `*-perry-viewer.png`, `*-perry-video.png`, `*-perry-attachments.png` |

`before/` has the same chat and Library on `qa` before this change.
