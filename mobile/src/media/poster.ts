/**
 * A video's first frame and length, for its tile. A player is made for it, read, and let go at once (at most two at a
 * time), so a chat full of videos holds no players; the frames are kept for the newest few videos only.
 */
import { createVideoPlayer, type VideoThumbnail } from "expo-video";
import { useEffect, useState } from "react";
import type { MediaItem } from "./media";

export type Poster = { image: VideoThumbnail | null; duration: number };

const KEEP = 24;
const AT_ONCE = 2;
const WAIT_MS = 15_000;
/** Newest last; a hit moves to the end. */
const posters = new Map<string, Poster>();
const pending = new Map<string, Promise<Poster>>();
let running = 0;
const queue: Array<() => void> = [];

function remember(key: string, poster: Poster) {
  posters.delete(key);
  posters.set(key, poster);
  while (posters.size > KEEP) posters.delete(posters.keys().next().value!);
}

function slot(): Promise<() => void> {
  return new Promise((resolve) => {
    const take = () => { running += 1; resolve(() => { running -= 1; queue.shift()?.(); }); };
    if (running < AT_ONCE) take();
    else queue.push(take);
  });
}

async function read(source: MediaItem["source"]): Promise<Poster> {
  const done = await slot();
  const player = createVideoPlayer({ uri: source.uri, headers: source.headers });
  player.muted = true;
  let stop = () => {};
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The video didn't load.")), WAIT_MS);
      const subscription = player.addListener("statusChange", ({ status, error }) => {
        if (status === "readyToPlay") resolve(player.duration);
        else if (status === "error") reject(new Error(error?.message ?? "The video didn't load."));
      });
      stop = () => { clearTimeout(timer); subscription.remove(); };
      if (player.status === "readyToPlay") resolve(player.duration);
    });
    stop();
    const [image] = await player.generateThumbnailsAsync(Math.min(0.5, duration / 2), { maxWidth: 480, maxHeight: 480 }).catch(() => [null]);
    return { image: image ?? null, duration };
  } finally {
    stop();
    player.release();
    done();
  }
}

/** The video's poster: null until it is read, and when it can't be. */
export function usePoster(item: Pick<MediaItem, "key" | "source" | "kind">): Poster | null {
  const [poster, setPoster] = useState<Poster | null>(() => posters.get(item.key) ?? null);
  const { key, kind } = item;
  const { uri } = item.source;
  const authorization = item.source.headers?.authorization;
  useEffect(() => {
    if (kind !== "video") return;
    const have = posters.get(key);
    if (have) { remember(key, have); setPoster(have); return; }
    let current = true;
    let flight = pending.get(key);
    if (!flight) {
      flight = read({ uri, headers: authorization ? { authorization } : undefined });
      pending.set(key, flight);
      void flight.then((made) => remember(key, made), () => {}).finally(() => pending.delete(key));
    }
    // One that can't be read stays a dark tile with its play mark; it is tried again the next time the tile shows.
    flight.then((made) => { if (current) setPoster(made); }, () => {});
    return () => { current = false; };
  }, [key, kind, uri, authorization]);
  return poster;
}
