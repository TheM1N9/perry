/**
 * What other apps send to Perry from the share sheet (plugins/share, modules/perry-share), while paired.
 *
 * iPhone: the share extension queues each share in an App Group folder (a manifest and its files); this sends them on
 * as the app runs, when it comes to the front, and when the extension says it queued one while the app was running. A share
 * for a chat goes into the chat outbox (new or recent chat: uploads, offline waiting and retry are the outbox's), one for a
 * to-do is added as to-do, and one that can't be sent for want of a connection stays queued. Files are moved, not read: a
 * photo is resized by the image decoder at size (compatible), anything else is sent from its file. Its recent chats go the
 * other way, for the extension's picker.
 *
 * Android: ACTION_SEND opens the app, which puts the text and files in New chat's box for the owner to send.
 */
import { requireOptionalNativeModule } from "expo";
import { usePathname, useRouter } from "expo-router";
import { Directory, File, Paths } from "expo-file-system";
import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { readCachedChatsNow } from "~/chats/cache";
import { addToDraft, readDraft } from "~/chats/drafts";
import { compatible, sizeOf, type LocalFile } from "~/chats/files";
import { outboxFor } from "~/chats/outbox";
import { newPicks, openNewChat } from "~/chats/picks";
import { usePerry } from "~/perry/provider";

type Shared = { text?: string | null; files: LocalFile[] };
type Native = {
  container?(): string | null;
  recordingFrames?(uri: string, limit: number): Promise<string[]>;
  takeShared?(): Promise<Shared | null>;
  addListener(event: "onQueued" | "onShared", listener: (event: Shared) => void): { remove(): void };
};
type Item = { id: string; kind: "chat" | "todo"; chatId?: string; note: string; text: string; links: string[]; files: { name: string; mime: string; path: string }[]; at: number };

// Absent in Expo Go, a browser and a build made without it.
const native = Platform.OS === "web" ? null : requireOptionalNativeModule<Native>("PerryShare");
/** Handled in one go; the rest wait for the next. */
const MOST_AT_ONCE = 10;
/** A share the app never took in this long (it was never opened, or not paired) is dropped with its files. */
const STALE_MS = 7 * 24 * 3_600_000;
const MOST_FILES = 10;
/** A photo over this is resized, when it is a kind that can be (files.ts: compatible). */
const LARGE_PHOTO_BYTES = 1_500_000;

const containerOf = () => { const uri = native?.container?.(); return uri ? new Directory(uri) : null; };

/** The words that go with a share: the owner's note, what was written, and the links. */
const wordsOf = (item: Item) => [item.note, item.text, ...item.links].map((part) => part.trim()).filter(Boolean).join("\n");

async function drain(container: Directory, send: (item: Item, files: LocalFile[]) => Promise<boolean>) {
  const queue = new Directory(container, "queue");
  if (!queue.exists) return;
  const folders = queue.list().filter((entry): entry is Directory => entry instanceof Directory);
  const found: { folder: Directory; item: Item }[] = [];
  for (const folder of folders) {
    const manifest = new File(folder, "item.json");
    // No manifest yet: the extension is still writing it.
    if (!manifest.exists) continue;
    try { found.push({ folder, item: JSON.parse(await manifest.text()) as Item }); } catch { folder.delete(); }
  }
  found.sort((a, b) => a.item.at - b.item.at);
  for (const { folder, item } of found.slice(0, MOST_AT_ONCE)) {
    if (Date.now() - item.at > STALE_MS) { folder.delete(); continue; }
    const files: LocalFile[] = [];
    // A to-do has only the files' names: nothing is moved, and nothing is left in the cache.
    for (const entry of item.kind === "todo" ? [] : item.files.slice(0, MOST_FILES)) {
      const from = new File(folder, entry.path);
      if (!from.exists) continue;
      // Into the app's cache, where the outbox clears a file once it is sent (dropOwnCopy); a move, so a large file is never copied.
      // Under its queued name (numbered): two files of a share can have the same name.
      const to = new File(Paths.cache, "share", item.id, entry.path.split("/").pop()!);
      to.parentDirectory.create({ intermediates: true, idempotent: true });
      from.move(to);
      const file: LocalFile = { uri: to.uri, name: entry.name, mime: entry.mime, size: await sizeOf(to.uri) };
      // HEIC becomes JPEG, and a large photo is made smaller as it is decoded (its size isn't known here, so a big file is taken for a big picture).
      files.push(entry.mime.startsWith("image/") ? await compatible(file, file.size > LARGE_PHOTO_BYTES ? { width: 4000, height: 4000 } : undefined).catch(() => file) : file);
    }
    const originals = files.length;
    // Always keep the original recording. A few stills let image-only engines see it too.
    for (const file of files.slice()) {
      if (!file.mime.startsWith("video/") || files.length >= MOST_FILES || !native?.recordingFrames) continue;
      const stills = await native.recordingFrames(file.uri, MOST_FILES - files.length).catch(() => []);
      for (const [index, uri] of stills.entries()) {
        files.push({ uri, name: `${file.name}-frame-${index + 1}.jpg`, mime: "image/jpeg", size: await sizeOf(uri) });
      }
    }
    // Not sent (no connection): the files go back where they were, and the whole share waits for the next time.
    if (!(await send(item, files).catch(() => false))) {
      for (const [index, file] of files.entries()) {
        try {
          if (index >= originals) new File(file.uri).delete();
          else new File(file.uri).move(new File(folder, item.files[index]?.path ?? `files/${file.name}`));
        } catch { /* left in the cache */ }
      }
      break;
    }
    folder.delete();
    void Notifications.dismissNotificationAsync(item.id).catch(() => {});
  }
}

export function ShareInbox() {
  const client = useConvex();
  const router = useRouter();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  useEffect(() => { pathRef.current = pathname; }, [pathname]);
  const { server } = usePerry().session!;
  const outbox = outboxFor(server, client);
  const { key, serverId } = server;

  useEffect(() => {
    if (!native) return;
    let alive = true;

    if (Platform.OS === "android") {
      const take = (shared: Shared | null | undefined) => {
        // A share the phone already handed over is kept even when this effect ran again meanwhile (a new connection): only the
        // moving to New chat waits for the screen to be there.
        if (!shared) return;
        // The drafts are loaded first (reading loads them): the app can have opened on the Board, Library or Settings.
        readDraft(serverId, "new");
        // Into the box if New chat is open (the app opens on it), else into its draft.
        addToDraft(serverId, "new", shared.files, MOST_FILES, shared.text);
        openNewChat(serverId);
        // Not again when it already shows: the app opened on New chat, and a second one would be under the first.
        if (alive && pathRef.current !== "/chat/new") router.navigate("/chat/new");
      };
      // Listening first: a share arriving between the two is then sent as an event, not kept for a next mount.
      const subscription = native.addListener("onShared", take);
      void native.takeShared?.().then(take, () => {});
      return () => { alive = false; subscription.remove(); };
    }

    let busy = false;
    let again = false;
    const send = async (item: Item, files: LocalFile[]): Promise<boolean> => {
      if (item.kind === "todo") {
        const title = [item.note.trim(), item.text.trim(), ...item.links, ...item.files.map((file) => file.name)].filter(Boolean).join(" — ").replace(/\s+/g, " ").slice(0, 200);
        if (!title) return true;
        await client.mutation(api.todos.add, { key, title });
        return true;
      }
      const chatId = item.chatId as Id<"conversations"> | undefined;
      outbox.send({ chatId: chatId ?? null, text: wordsOf(item), files, duringReply: false, ...(chatId ? {} : { picks: newPicks(serverId) }) });
      return true;
    };
    const recent = (container: Directory) => {
      const chats = (readCachedChatsNow(serverId) ?? []).filter((chat) => !chat.label).slice(0, 8).map(({ id, title }) => ({ id, title }));
      const file = new File(container, "recent.json");
      if (!file.exists) file.create();
      file.write(JSON.stringify({ chats }));
    };
    const run = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try {
        const container = containerOf();
        if (!container) return;
        do { again = false; await drain(container, send); } while (again && alive);
        recent(container);
      } catch { /* the next time */ } finally { busy = false; }
    };
    void run();
    const state = AppState.addEventListener("change", (next) => { if (next === "active") void run(); });
    const queued = native.addListener("onQueued", () => void run());
    return () => { alive = false; state.remove(); queued.remove(); };
  }, [client, outbox, router, key, serverId]);

  return null;
}
