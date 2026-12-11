/**
 * The owner's projects on the phone (convex/projects.ts): their names, which one's chats the Chats tab shows, and which
 * one a new chat starts in. The names are kept on the phone, so they are there in the first frame and offline. A Perry
 * without projects has none of it, and the app then shows none of it.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { clearKept, readKeptNow, writeKept } from "./kept";
import { outboxFor } from "./outbox";
import { pickNewProject, useNewProject, useQuiet } from "./picks";

type ProjectId = Id<"projects">;
export type Project = { id: ProjectId; name: string };
type Server = { key: string; serverId: string };

const KEPT = "projects";
/** The paired Perry's; another Perry's replace them. */
type Held = { serverId: string; projects: Project[] | null; made: Project | null; filter: ProjectId | null };
let held: Held | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function heldFor(serverId: string): Held {
  if (held?.serverId !== serverId) {
    const kept = readKeptNow<{ serverId: string; projects: Project[] }>(KEPT);
    held = { serverId, projects: kept?.serverId === serverId && Array.isArray(kept.projects) ? kept.projects : null, made: null, filter: null };
  }
  return held!;
}

function hold(serverId: string, change: Partial<Held>) {
  held = { ...heldFor(serverId), ...change };
  for (const listener of listeners) listener();
}

export function clearProjects() {
  held = null;
  clearKept(KEPT);
}

/** Every project by name; null while none is known of, or where the paired Perry has no projects. */
export function useProjects({ key, serverId }: Server): Project[] | null {
  const read = useQuiet(api.projects.list, { key });
  const now = useSyncExternalStore(subscribe, () => heldFor(serverId), () => heldFor(serverId));
  const live = read.value ? JSON.stringify(read.value.map(({ id, name }) => ({ id, name }))) : null;
  useEffect(() => {
    if (!live || live === JSON.stringify(heldFor(serverId).projects)) return;
    const projects = JSON.parse(live) as Project[];
    // Perry's list, newer than one just made here, says whether that is there.
    hold(serverId, { projects, made: null });
    writeKept(KEPT, { serverId, projects });
  }, [live, serverId]);
  const { gone } = read;
  return useMemo(() => {
    const projects = live ? JSON.parse(live) as Project[] : now.projects;
    if (gone || !projects) return null;
    // One just made here is among them before Perry's list says so.
    const { made } = now;
    return !made || projects.some((project) => project.id === made.id) ? projects
      : [...projects, made].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  }, [live, gone, now]);
}

/** The project whose chats the Chats tab shows; all of them while it has none, or once that one is deleted. */
export function useShownProject(serverId: string, projects: Project[] | null): Project | undefined {
  const { filter } = useSyncExternalStore(subscribe, () => heldFor(serverId), () => heldFor(serverId));
  return filter ? projects?.find((project) => project.id === filter) : undefined;
}

/** The project the next new chat starts in, while it is there. */
export function useNewChatProject(serverId: string, projects: Project[] | null): Project | undefined {
  const id = useNewProject(serverId);
  return id ? projects?.find((project) => project.id === id) : undefined;
}

/** What a list of projects is chosen from for: the chats shown, or the next new chat. */
export type For = "shown" | "new";

export function chooseProject(serverId: string, what: For, id: ProjectId | undefined) {
  if (what === "new") pickNewProject(serverId, id);
  else hold(serverId, { filter: id ?? null });
}

/** The project the Chats tab shows now, for the New chat button beside the tabs; none once it is deleted. */
export function shownProjectId(serverId: string): ProjectId | undefined {
  const { projects, made, filter } = heldFor(serverId);
  return filter && (made?.id === filter || projects?.some((project) => project.id === filter)) ? filter : undefined;
}

/** Made here: chosen at once for what it was made for. */
export function madeProject(serverId: string, what: For, project: Project) {
  if (!heldFor(serverId).projects?.some((other) => other.id === project.id)) hold(serverId, { made: project });
  chooseProject(serverId, what, project.id);
}

/** Deleted here: it goes before Perry's list says so. */
export function removedProject(serverId: string, id: ProjectId) {
  const { projects, made, filter } = heldFor(serverId);
  const left = projects?.filter((project) => project.id !== id) ?? null;
  if (left) writeKept(KEPT, { serverId, projects: left });
  hold(serverId, { projects: left, ...(made?.id === id ? { made: null } : {}), ...(filter === id ? { filter: null } : {}) });
}

/** The computer a chat ran on before a move, as Perry answered it; null from a Perry that doesn't say. */
export type Moved = { ranOn: string | null } | null;

/**
 * Move a chat into a project, or out of one with null. It shows there at once; Perry's answer settles it, or puts it back.
 * A computer picked for it stays behind, as a project can have its own; `undoing` a move gives the chat back its computer.
 */
export function useMoveChat({ key, serverId }: Server) {
  const client = useConvex();
  const move = useMutation(api.projects.moveChat);
  return useMemo(() => async (id: Id<"conversations">, project: Project | null, undoing?: Moved): Promise<Moved> => {
    let moved: Moved = null;
    await outboxFor({ serverId, key }, client).insteadOfPicks(id, ["projectId", "runnerId"], async () => { moved = await move.withOptimisticUpdate((store) => {
      const { project: _was, ...chat } = store.getQuery(api.dashboard.getChat, { key, id }) ?? {} as never;
      if (chat.title !== undefined) store.setQuery(api.dashboard.getChat, { key, id }, { ...chat, ...(project ? { project } : {}) });
    })({ key, id, projectId: project?.id ?? null, ...undoing }); });
    return moved;
  }, [client, key, serverId, move]);
}

// --- What a chat asks of, and is asked by, the screens around it ------------------------------------------------------

/** The open chats that can be moved, each by its own screens, the newest last, which say so with Undo: for the list of projects over them. */
const movers = new Map<string, Array<(project: Project | null) => void>>();
export function onMove(chat: string, move: (project: Project | null) => void): () => void {
  movers.set(chat, [...movers.get(chat) ?? [], move]);
  return () => {
    const left = movers.get(chat)?.filter((other) => other !== move);
    if (left?.length) movers.set(chat, left);
    else movers.delete(chat);
  };
}
export const moveOpenChat = (chat: string, project: Project | null) => movers.get(chat)?.at(-1)?.(project);
