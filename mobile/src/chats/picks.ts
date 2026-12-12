/**
 * Which model answers a chat, how long it thinks, what it may do and where it runs: what the composer's logo shows
 * and the Chat settings sheet changes; and the project a new chat starts in (projects.ts). Only what the paired Perry offers: its signed-in engines' models, and computers
 * that are there. A Perry too old to say leaves the control out.
 *
 * A chat that exists keeps its settings in Perry, changed there at once. A new chat has them here until its first
 * message takes them along (outbox.ts); what isn't picked is as the desktop has it: the default engine, the last
 * chat's model and thinking, and the default access. Access is never carried into the next new chat, nor kept on the
 * phone. What Perry offered last is kept, so the logo is there in the first frame and offline.
 */
import type { FunctionReference } from "convex/server";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useConvex, useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { chatModel, currentModel, effortUnused, type Access, type ModelOption } from "@/convex/lib/commands";
import type { EngineKind } from "@/convex/lib/engines";
import { readDraft } from "./drafts";
import { computerName } from "~/perry/server";
import { clearKept, readKeptNow, writeKept } from "./kept";
import { outboxFor, type Outbox } from "./outbox";

export type Picks = { engine?: EngineKind; model?: string; effort?: string; access?: Access; runnerId?: Id<"runners">; projectId?: Id<"projects"> };
export type Computer = { id: Id<"runners">; name: string; online: boolean; engines: EngineKind[] };

// --- A new chat's own picks -----------------------------------------------------------------------------------------

const PICKS = "new-chat";
/** The paired Perry's; another Perry's replace them. */
let held: { serverId: string; picks: Picks } | null = null;
const listeners = new Set<() => void>();

export function newPicks(serverId: string): Picks {
  if (held?.serverId !== serverId) {
    const kept = readKeptNow<{ serverId: string; picks: Picks }>(PICKS);
    held = { serverId, picks: kept?.serverId === serverId ? { ...kept.picks, access: undefined } : {} };
  }
  return held!.picks;
}

function setNewPicks(serverId: string, picks: Picks) {
  held = { serverId, picks };
  writeKept(PICKS, { serverId, picks: { ...picks, access: undefined } });
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The model and thinking of the new chat sent last, until Perry names another last chat than it did then (`over`): offline it can't yet. */
let sent: { serverId: string; last: Picks; over: string } | null = null;
/** The last chat's picks as Perry named them last. */
let named = "";

/** A new chat was sent: its model and thinking are the last chat's now; access, the computer and the project were for that chat alone. */
export function sentNewChat(serverId: string, { engine, model, effort }: Picks) {
  sent = { serverId, last: { engine, model, effort }, over: named };
  setNewPicks(serverId, {});
}

/**
 * The owner takes a message back. What a chat not made yet was picked with is there for the next new one (its access and
 * its project only on the same screen, `here`: what is typed for a new chat elsewhere isn't about them); a chat that was made keeps its own (outbox.ts).
 */
export function takeBack(serverId: string, outbox: Outbox, requestId: string, here: boolean) {
  const item = outbox.snapshot().find((one) => one.requestId === requestId);
  if (item?.picks && !item.chatId && Object.values(newPicks(serverId)).every((pick) => pick === undefined)) setNewPicks(serverId, here ? item.picks : { ...inProject(item.picks, undefined), access: undefined });
  outbox.discard(requestId);
}

/**
 * New chat opened afresh: in the project whose chats were showing, if one's were. What was typed and never sent is
 * still there, with the project it was typed for; Full access picked for it is not still on.
 */
export function openNewChat(serverId: string, projectId?: Id<"projects">) {
  const picks = newPicks(serverId);
  const draft = readDraft(serverId, "new");
  const next = projectId ?? (draft.text.trim() || draft.files.length ? picks.projectId : undefined);
  const access = picks.access === "full" ? undefined : picks.access;
  if (access !== picks.access || next !== picks.projectId) setNewPicks(serverId, { ...inProject(picks, next), access });
}

/** A project can have a computer of its own: one picked before goes with the project it was picked in. */
const inProject = (picks: Picks, projectId: Id<"projects"> | undefined): Picks => projectId === picks.projectId ? picks : { ...picks, projectId, runnerId: undefined };

/** The project the next new chat starts in. */
export const pickNewProject = (serverId: string, projectId: Id<"projects"> | undefined) => setNewPicks(serverId, inProject(newPicks(serverId), projectId));
export const useNewProject = (serverId: string) => useSyncExternalStore(subscribe, () => newPicks(serverId).projectId, () => newPicks(serverId).projectId);

export function clearPicks() {
  held = null;
  offered = null;
  sent = null;
  clearKept(PICKS);
  clearKept(OFFERED);
}

// --- What Perry offers ----------------------------------------------------------------------------------------------

type Offered = { models?: ModelOption[]; last?: Picks; access?: Access; computers?: Computer[] | null };
const OFFERED = "chat-options";
let offered: { serverId: string; value: Offered } | null = null;

function keptOffered(serverId: string): Offered {
  if (offered?.serverId !== serverId) {
    const kept = readKeptNow<{ serverId: string; value: Offered }>(OFFERED);
    offered = { serverId, value: kept?.serverId === serverId ? kept.value : {} };
  }
  return offered!.value;
}

/** A read that only leaves its control out when it fails, or when this Perry doesn't have it, rather than taking the chat down. */
export function useQuiet<Q extends FunctionReference<"query", "public">>(query: Q, args: Q["_args"] | "skip"): { value?: Q["_returnType"]; gone: boolean } {
  // The hook has run before anything throws, so catching keeps the hooks' order. A Perry that is only away for now
  // doesn't throw: what it offered last stands.
  try { return { value: useOptionalQuery(query, args).value, gone: false }; } catch { return { gone: true }; }
}

type Chat = { engine?: EngineKind; model?: string; effort?: string; access?: Access; isRunning?: boolean } | null | undefined;

export type ChatPicks = {
  /** Every model offered, grouped by engine in the sheet; empty while none is known. */
  models: ModelOption[];
  engine?: EngineKind;
  model?: ModelOption;
  /** The levels the model takes, and the one it thinks at. */
  levels: string[];
  level?: string;
  /** Unset where the paired Perry has no access levels. */
  access?: Access;
  /** Where it can run, when there is a choice; `computer` unset lets Perry choose (a new chat only). */
  computers: Computer[];
  computer?: Computer;
  /** What a new chat's first message takes along. */
  picks: Picks;
  pickModel: (model: ModelOption) => Promise<void>;
  pickLevel: (level: string) => Promise<void>;
  pickAccess: (access: Access) => Promise<void>;
  pickComputer: (id: Id<"runners"> | undefined) => Promise<void>;
};

/**
 * `id` unset: a new chat. `chat`: the open chat as Perry has it (getChat). `sending`: what its first message, still on
 * its way, was picked with: those are its settings until Perry has them. `project`: a new chat's, which can have a
 * computer of its own.
 */
export function useChatPicks(server: { key: string; serverId: string }, id: Id<"conversations"> | undefined, chat: Chat, sending: Picks | undefined, project?: Id<"projects">): ChatPicks {
  const { key, serverId } = server;
  const client = useConvex();
  const own = useSyncExternalStore(subscribe, () => newPicks(serverId), () => newPicks(serverId));
  const known = keptOffered(serverId);
  const scope = id ? { key, conversationId: id } : { key, ...(project ? { projectId: project } : {}) };
  // A chat that isn't there has nothing to offer; one not read yet is asked about beside it.
  const asked = id && chat === null ? "skip" as const : scope;
  const computersRead = useQuiet(api.computers.options, asked);
  const computersNow = computersRead.gone ? null : computersRead.value;
  // Until Perry says which a project's chats can use, only the one picked in it is known to be among them.
  const before = project ? known.computers?.filter((item) => item.id === (sending ?? own).runnerId) : known.computers;
  const listed = (computersNow === undefined ? (id ? undefined : before) : computersNow && computersNow.computers as Computer[]) ?? null;
  const all = useMemo(() => listed?.map((item) => ({ ...item, name: computerName(item.name) })) ?? null, [listed]);
  const usable = useMemo(() => all?.filter((item) => item.online && item.engines.length) ?? [], [all]);
  // A computer picked for a new chat that has gone offline since is not where it runs.
  const target = id ? undefined : usable.find((item) => item.id === (sending ?? own).runnerId);
  const modelsRead = useQuiet(api.models.options, asked === "skip" ? asked : { ...asked, ...(target ? { runnerId: target.id } : {}) });
  const lastRead = useQuiet(api.dashboard.getLastPicks, id ? "skip" : { key });
  const accessRead = useQuiet(api.dashboard.getDefaultAccess, { key });

  const models = useMemo(() => modelsRead.value?.models ?? (modelsRead.gone ? [] : known.models ?? []), [modelsRead.value, modelsRead.gone, known.models]);
  const lastNamed = lastRead.value ?? known.last;
  const lastKey = JSON.stringify(lastNamed ?? null);
  useEffect(() => {
    if (id) return;
    named = lastKey;
    if (sent && sent.over !== lastKey) sent = null;
  }, [id, lastKey]);
  // Perry names the last chat on the owner's engine: one on another (its computer had only that) isn't the next one's.
  const last = sent?.serverId === serverId && sent.over === lastKey && (!lastNamed?.engine || sent.last.engine === lastNamed.engine) ? sent.last : lastNamed;
  const defaultAccess = accessRead.value ?? (accessRead.gone ? undefined : known.access);

  // Kept as offered to a new chat on any computer, so the next launch starts with the same.
  const keep = id || target || project ? null : JSON.stringify({
    models: modelsRead.value?.models ?? known.models, last: lastRead.value ?? known.last, access: accessRead.value ?? known.access,
    computers: computersNow === undefined ? known.computers : computersNow && computersNow.computers,
  });
  useEffect(() => {
    if (!keep || keep === JSON.stringify(keptOffered(serverId))) return;
    const value = JSON.parse(keep) as Offered;
    offered = { serverId, value };
    writeKept(OFFERED, { serverId, value });
  }, [keep, serverId]);

  // As the desktop resolves them (components/dashboard/chat/chat-screen.tsx).
  const has = sending ? { ...chat, ...sending } : chat;
  const set = Boolean(id || sending);
  const preferred = own.engine ?? last?.engine;
  const engine = set ? has?.engine : preferred && target && !target.engines.includes(preferred) ? (last?.engine && target.engines.includes(last.engine) ? last.engine : target.engines[0]) : preferred;
  const candidate = set ? has?.model : own.model ?? last?.model;
  const modelId = (set || models.some((option) => option.id === candidate && option.engine === engine) ? candidate : undefined) || currentModel(models, undefined, engine);
  const model = chatModel(models, modelId, engine);
  const picked = (set ? has?.effort : own.effort ?? last?.effort) || undefined;
  const levels = useMemo(() => (model?.efforts ?? []).filter((level) => level !== "default"), [model]);
  const level = model && picked && !effortUnused(model, picked) ? picked : model?.defaultEffort;
  const access = defaultAccess === undefined ? undefined : (set ? has?.access : own.access) ?? defaultAccess;

  const currentId = id ? sending?.runnerId ?? computersNow?.current : target?.id;
  const current = all?.find((item) => item.id === currentId);
  // Once a computer is picked the choice stays, to go back to any, also while the others are away.
  const choice = usable.length > 1 || Boolean(target) || Boolean(current && usable.length && !usable.includes(current));
  // A computer may list models of an engine that can't answer there yet (too old for Perry): not a choice. The one this
  // chat already uses stays, so its settings still say what they are.
  // With no computer picked, a new chat can go to any that answers.
  const runs = useMemo(() => id ? current?.engines : target?.engines ?? usable.flatMap((item) => item.engines), [id, current, target, usable]);
  const offers = useMemo(() => runs?.length ? models.filter((option) => runs.includes(option.engine) || (set && option.engine === engine)) : models, [models, runs, set, engine]);
  const computers = useMemo(() => !choice ? [] : current && !usable.includes(current) ? [current, ...usable] : usable, [choice, current, usable]);

  // A choice shows at once; Perry's answer settles it, or puts it back.
  const setModel = useMutation(api.dashboard.setChatModel);
  const setEffort = useMutation(api.dashboard.setChatEffort);
  const setAccess = useMutation(api.dashboard.setChatAccess);
  const select = useMutation(api.computers.select);
  /** Of a chat that exists: what its first message was picked with no longer counts, unless Perry doesn't take the change. */
  const instead = useCallback((names: Array<keyof Picks>, change: () => Promise<unknown>) =>
    outboxFor({ serverId, key }, client).insteadOfPicks(id!, names, change), [id, key, serverId, client]);
  const pickModel = useCallback(async (next: ModelOption) => {
    if (!id) return setNewPicks(serverId, { ...newPicks(serverId), engine: next.engine, model: next.id });
    await instead(["engine", "model"], () => setModel.withOptimisticUpdate((store, args) => {
      const now = store.getQuery(api.dashboard.getChat, { key, id });
      if (now) store.setQuery(api.dashboard.getChat, { key, id }, { ...now, model: args.model, engine: args.engine ?? now.engine });
    })({ key, id, model: next.id, engine: next.engine }));
  }, [id, key, serverId, instead, setModel]);
  const pickLevel = useCallback(async (next: string) => {
    if (!id) return setNewPicks(serverId, { ...newPicks(serverId), effort: next });
    await instead(["effort"], () => setEffort.withOptimisticUpdate((store, args) => {
      const now = store.getQuery(api.dashboard.getChat, { key, id });
      if (now) store.setQuery(api.dashboard.getChat, { key, id }, { ...now, effort: args.effort });
    })({ key, id, effort: next }));
  }, [id, key, serverId, instead, setEffort]);
  const pickAccess = useCallback(async (next: Access) => {
    if (!id) return setNewPicks(serverId, { ...newPicks(serverId), access: next });
    await instead(["access"], () => setAccess.withOptimisticUpdate((store, args) => {
      const now = store.getQuery(api.dashboard.getChat, { key, id });
      if (now) store.setQuery(api.dashboard.getChat, { key, id }, { ...now, access: args.access });
    })({ key, id, access: next }));
  }, [id, key, serverId, instead, setAccess]);
  const sendingEngine = sending?.engine;
  const pickComputer = useCallback(async (next: Id<"runners"> | undefined) => {
    if (!id) return setNewPicks(serverId, { ...newPicks(serverId), runnerId: next });
    if (!next) return;
    // Moved to a computer without its engine, the chat gets one that is there.
    const stays = !sendingEngine || all?.find((item) => item.id === next)?.engines.includes(sendingEngine);
    await instead(stays ? ["runnerId"] : ["runnerId", "engine", "model", "effort"], () => select({ key, conversationId: id, runnerId: next }));
  }, [id, key, serverId, all, sendingEngine, instead, select]);

  return {
    models: offers, engine, model, levels, level, access, computers, computer: current,
    picks: {
      ...(engine ? { engine } : {}), ...(modelId ? { model: modelId } : {}),
      // Only what this Perry said it has: an older one refuses a setting it doesn't know.
      ...(models.length ? { effort: own.effort ?? last?.effort ?? "" } : {}),
      ...(access && own.access ? { access: own.access } : {}), ...(target ? { runnerId: target.id } : {}), ...(project ? { projectId: project } : {}),
    },
    pickModel, pickLevel, pickAccess, pickComputer,
  };
}

/** "xhigh" reads "Extra high", as on the desktop. */
export const levelName = (level: string) => level === "xhigh" ? "Extra high" : `${level[0]?.toUpperCase() ?? ""}${level.slice(1)}`;
/** Under Claude's logo, "Opus 5.5" says enough. */
export const modelName = (model: ModelOption) => model.name.replace(/^Claude\s+/i, "").trim() || model.name;
