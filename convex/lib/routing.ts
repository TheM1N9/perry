import { ENGINE_LABELS, ENGINES, type EngineKind } from "./engines";
import { modelsOf, type ModelOption } from "./commands";
import { clock, resetsText, usedNow, type EngineUsage } from "./usage";

/**
 * How Perry picks the engine, model and thinking level for work, and where
 * work goes when an engine's plan runs out (issue #189). One rule, said in
 * every run's details:
 *
 *   1. What the work is, and how big, gives a tier:
 *        quick     chat names, reviews of an action, the heartbeat, a reminder (a one-time job)
 *        standard  a chat, a recurring job or one an event starts, the daily summary, a background task with a short brief
 *        deep      a background task with a long brief (LONG_BRIEF), the nightly memory consolidation
 *   2. The tier gives the model and thinking level on an engine:
 *        quick     its fastest model (one named mini, flash, fast, haiku, lite, luna…), at low
 *        standard  its default model, at its default level
 *        deep      its strongest model (one named opus, pro, heavy, max…), at high
 *   3. The engine is the work's own (the one picked for it, or the engine of its own a chat is on),
 *      else the owner's default engine (installation.defaultEngine), while that has room.
 *
 * The owner's pick wins over 1 and 2, and Perry's own (create_job, queue_task) over the tier's.
 * Required native-tool lockdown excludes incompatible engines first. Otherwise routing steps in for a plan's limit:
 * when the engine has no room, the work moves to the
 * default engine if that has room, else to the signed-in engine with the most of its plan left,
 * and says why; work the owner said to keep on its engine (`stay`) waits for its reset instead, and so
 * does a background task given a model (issue #345): it waits for that engine's reported reset, and with
 * none reported it fails saying so, never moving to another engine.
 * Background work with nowhere to go waits for the earliest reset rather than failing. A chat
 * moves only when its engine's plan is used up: the owner is there, and the last of a plan is
 * theirs. An engine that is only signed out is not routed around: the work stays, and says so.
 * With no engine for the work and no default chosen there is nothing to route: Perry asks the
 * owner to choose (codex.enqueueTurn), and routing never picks a default for them. Ties
 * between engines with equally much plan left go to the engines the owner chose, then by name:
 * no vendor comes first.
 *
 * Pure, with no server imports: the server routes with it, and the dashboard explains it.
 */

export const TIERS = ["quick", "standard", "deep"] as const;
export type Tier = (typeof TIERS)[number];
export const isTier = (value: unknown): value is Tier => (TIERS as readonly unknown[]).includes(value);

/**
 * Past this share of any of its windows, an engine takes no more background
 * work (jobs, tasks, names, reviews): the last tenth of a plan is kept for the
 * owner's own chats, which matter more than anything Perry does by itself, and
 * one long task can spend several percent of a 5-hour window. Chats use an
 * engine until it is used up.
 */
export const BACKGROUND_CAP = 90;
/**
 * Essential work that is cheap (the heartbeat and reminders: quick tier, an engine's fastest model at low) goes on
 * past BACKGROUND_CAP, up to this share of a window, when no engine has room under it: a heartbeat that waits days
 * for a weekly reset misses everything it is for, while a quick look every half hour costs a sliver of a plan. The
 * last few percent stay the owner's.
 */
export const ESSENTIAL_CAP = 97;
/**
 * A limit an engine refused a turn for, with no window that says when it ends
 * (Grok and Antigravity report none), keeps work off it this long; then the
 * next piece of work tries it again, and a refusal starts another hour.
 */
export const HIT_HOLD_MS = 60 * 60_000;
/** A background task's brief this long or longer is deep work: a paragraph or more, with several things to deliver. */
export const LONG_BRIEF = 500;
/** Work that waits for a reset starts this long after it, so the engine's own clock has turned over too. */
export const RESET_MARGIN_MS = 15_000;

export type Work =
  | { kind: "chat" }
  | { kind: "job"; builtin?: "heartbeat" | "daily-summary" | "consolidate" | "brain-review"; once?: boolean; event?: boolean }
  | { kind: "task"; brief: number }
  | { kind: "title" }
  | { kind: "review" }
  | { kind: "meeting" };

/** Work that must not wait days for a reset: run past BACKGROUND_CAP, up to ESSENTIAL_CAP, while it stays on the quick tier. */
export const isEssential = (work: Work) => work.kind === "job" && (work.builtin === "heartbeat" || Boolean(work.once));

/** The tier for a piece of work, and why, as a phrase: "quick, for the heartbeat". */
export function tierOf(work: Work): { tier: Tier; why: string } {
  switch (work.kind) {
    case "title": return { tier: "quick", why: "naming a chat" };
    case "review": return { tier: "quick", why: "reviewing one action" };
    case "meeting": return { tier: "standard", why: "writing up a call" };
    case "chat": return { tier: "standard", why: "a chat" };
    case "task": return work.brief >= LONG_BRIEF
      ? { tier: "deep", why: "a background task with a long brief" }
      : { tier: "standard", why: "a background task with a short brief" };
    case "job":
      if (work.builtin === "heartbeat") return { tier: "quick", why: "the heartbeat, a quick look over what is going on" };
      if (work.builtin === "daily-summary") return { tier: "standard", why: "the daily summary" };
      if (work.builtin === "consolidate") return { tier: "deep", why: "the nightly memory consolidation" };
      if (work.builtin === "brain-review") return { tier: "deep", why: "the weekly Brain review" };
      if (work.once) return { tier: "quick", why: "a reminder, run once" };
      return { tier: "standard", why: work.event ? "a job an event starts" : "a scheduled job" };
  }
}

const QUICK_MODEL = /\b(mini|nano|flash|fast|haiku|lite|luna|small|spark|instant)\b/i;
const DEEP_MODEL = /\b(opus|pro|heavy|max|ultra)\b/i;

/** The tier's model on an engine: by name for quick and deep, else the engine's default. */
export function modelFor(models: ModelOption[], engine: EngineKind, tier: Tier): ModelOption | undefined {
  const offered = modelsOf(models, engine);
  const fallback = offered.find((model) => model.isDefault) ?? offered[0];
  const named = (pattern: RegExp, not?: RegExp) => offered.find((model) => pattern.test(`${model.id} ${model.name}`) && !not?.test(`${model.id} ${model.name}`));
  if (tier === "quick") return named(QUICK_MODEL) ?? fallback;
  if (tier === "deep") return named(DEEP_MODEL, QUICK_MODEL) ?? fallback;
  return fallback;
}

/** The tier's thinking level on a model: low, its default, or high, among those it takes. */
export function effortFor(model: ModelOption | undefined, tier: Tier): string | undefined {
  const efforts = model?.efforts ?? [];
  if (!efforts.length) return undefined;
  if (tier === "quick") return efforts.find((level) => level === "low") ?? efforts[0];
  if (tier === "deep") return efforts.includes("high") ? "high" : model?.defaultEffort ?? efforts.at(-1);
  return model?.defaultEffort ?? (efforts.includes("medium") ? "medium" : undefined);
}

/**
 * How much room an engine has for more work: none (out), not for background
 * work (low, past `cap`), or room. `until` is when that changes, when known;
 * `used` the fullest window's share, for ranking engines.
 */
export type Room = { state: "room" | "low" | "out"; used: number | null; until?: number; resetKnown?: boolean; why?: string };

export function roomOf(engine: EngineKind, usage: EngineUsage | undefined, now: number, cap: number, timeZone?: string): Room {
  const label = ENGINE_LABELS[engine];
  const windows = usage?.limits?.windows ?? [];
  const fullest = [...windows].sort((a, b) => usedNow(b, now) - usedNow(a, now) || (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0];
  const used = fullest ? usedNow(fullest, now) : null;
  const resets = fullest ? resetsText(fullest, now, timeZone) : "";
  // Every blocking window must open. A weekly cap can outlast the five-hour cap.
  const resetOf = (threshold: number) => {
    const blocked = windows.filter(window => usedNow(window, now) >= threshold);
    return blocked.length && blocked.every(window => window.resetsAt !== undefined && Number.isFinite(window.resetsAt))
      ? Math.max(...blocked.map(window => window.resetsAt!)) : undefined;
  };
  if (fullest && used !== null && used >= 100) {
    const until = resetOf(100);
    return { state: "out", used, until, resetKnown: until !== undefined, why: `${label}'s ${fullest.label.toLowerCase()} limit is used up${resets ? ` and ${resets}` : ""}` };
  }
  // A hit is past once limits read after it show room, or after HIT_HOLD_MS when nothing says.
  const hit = usage?.hit;
  const resetPassed = hit && windows.some(window => window.usedPercent >= 100 && window.resetsAt !== undefined && window.resetsAt <= now && window.resetsAt >= hit.at);
  if (hit && !resetPassed && now - hit.at < HIT_HOLD_MS && !(windows.length && usage!.limits!.at > hit.at)) {
    return { state: "out", used, until: hit.at + HIT_HOLD_MS, why: `${label} refused a reply for its plan's limit` };
  }
  if (fullest && used !== null && used >= cap) {
    const until = resetOf(cap);
    return { state: "low", used, until, resetKnown: until !== undefined, why: `${Math.round(used)}% of ${label}'s ${fullest.label.toLowerCase()} limit is used` };
  }
  return { state: "room", used };
}

/** The owner's pick. An empty model/effort deliberately uses that engine/model's default. */
export type OwnerPick = { engine?: EngineKind; model?: string; effort?: string; stay?: boolean };
/** Perry's own pick (create_job, update_job, queue_task): a tier, or a model and level. */
export type PerryPick = { tier?: Tier; engine?: EngineKind; model?: string; effort?: string };

/** Where the work was moved from, and why: what "keep it there" puts back. */
export type Moved = { engine: EngineKind; model?: string; why: string };

export type Choice = {
  engine: EngineKind;
  model?: string;
  effort?: string;
  tier: Tier;
  /** Who chose the model: the owner, Perry by its tools, or the tier's rule. */
  by: "owner" | "perry" | "auto";
  /** Said in the run's details. */
  why: string;
  movedFrom?: Moved;
  /** Nothing has room for this background work: it waits until then. */
  wait?: { until: number; why: string };
  /** A task given a model, whose engine has no room and reports no reset: it fails with this, rather than move. */
  fail?: string;
};

export type RouteInput = {
  work: Work;
  owner?: OwnerPick;
  perry?: PerryPick;
  /** The engine the work's chat is on, when it has one of its own. */
  current?: EngineKind;
  /** The owner's default engine (installation.defaultEngine): the work's engine when nothing else names one. */
  preferred?: EngineKind;
  /** Why `preferred` is the owner's, in the run's details. Unset: "your default engine". */
  preferredIs?: string;
  /** What `current` is, in the run's details, when it is not simply where the work already was. */
  currentIs?: string;
  /** Signed in and recent enough on a computer that is online. */
  engines: EngineKind[];
  /** A required capability, separate from sign-in/availability. */
  lockable?: EngineKind[];
  models: ModelOption[];
  usage: Partial<Record<EngineKind, EngineUsage>>;
  /** The owner is waiting on it (a chat): an engine is used until it is out, never left for its last tenth. */
  attended?: boolean;
  /** Owner web work can wait for its selected engine's reported reset. */
  waitForReset?: boolean;
  /** Engines that just refused this very turn for a limit. */
  avoid?: EngineKind[];
  now: number;
  timeZone?: string;
};

/** The last tie-break between engines: by name, so no vendor comes first. */
const byName = (a: EngineKind, b: EngineKind) => ENGINE_LABELS[a].localeCompare(ENGINE_LABELS[b]);

const clockAt = (at: number, timeZone?: string) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone });

/**
 * The engine, model and thinking level for a piece of work, and why; or how
 * long it waits. Null when nothing names an engine for it and the owner has
 * chosen no default: Perry asks rather than picking one.
 */
export function route(input: RouteInput): Choice | null {
  const { work, owner, perry, models, usage, now, timeZone } = input;
  const given = perry?.tier;
  const { tier, why: kind } = given ? { tier: given, why: "Perry's pick" } : tierOf(work);
  const cap = input.attended ? 100 : BACKGROUND_CAP;
  const avoid = new Set(input.avoid ?? []);
  const lockable = input.lockable;
  const eligible = lockable ? input.engines.filter(engine => lockable.includes(engine)) : input.engines;
  const usable = eligible.filter((engine) => !avoid.has(engine));
  const rooms = new Map(ENGINES.map((engine) => [engine, roomOf(engine, usage[engine], now, cap, timeZone)]));
  const room = (engine: EngineKind) => rooms.get(engine)!;
  const home = owner?.engine ?? perry?.engine ?? input.current ?? input.preferred;
  if (!home) return null;
  const whyNot = (engine: EngineKind) => avoid.has(engine) ? `${ENGINE_LABELS[engine]} refused it for its plan's limit`
    : !input.engines.includes(engine) ? `${ENGINE_LABELS[engine]} isn't signed in on a computer that is online`
      : !eligible.includes(engine) ? `${ENGINE_LABELS[engine]} cannot disable native tools for preparation`
      : room(engine).why ?? `${ENGINE_LABELS[engine]} has no room`;

  const pick = (engine: EngineKind): Pick<Choice, "model" | "effort" | "by"> & { said: string } => {
    const offered = modelsOf(models, engine);
    const listed = (id?: string) => id && (!offered.length || offered.some((model) => model.id === id)) ? id : undefined;
    const defaultModel = owner?.engine === engine && owner.model === "";
    const ownerModel = owner?.engine === engine ? listed(owner.model) : undefined;
    const perryModel = !defaultModel && !ownerModel && (perry?.engine ?? engine) === engine ? listed(perry?.model) : undefined;
    const chosen = ownerModel ?? perryModel;
    const model = chosen ? offered.find((item) => item.id === chosen) : modelFor(models, engine, defaultModel ? "standard" : tier);
    const takes = (level?: string) => level && (!model?.efforts?.length || model.efforts.includes(level)) ? level : undefined;
    const ownerEffort = owner?.engine === undefined || owner.engine === engine ? takes(owner?.effort) : undefined;
    const perryEffort = !ownerEffort ? takes(perry?.effort) : undefined;
    const defaultEffort = (owner?.engine === undefined || owner.engine === engine) && owner?.effort === "";
    const effort = defaultEffort ? effortFor(model, "standard") : ownerEffort ?? perryEffort ?? effortFor(model, tier);
    const by = defaultModel || defaultEffort || ownerModel || ownerEffort ? "owner" : perryModel || perryEffort || given ? "perry" : "auto";
    const name = chosen ?? model?.id;
    const said = by === "owner" ? `Your pick: ${[name, effort].filter(Boolean).join(" at ")}`
      : by === "perry" ? `Perry's pick${given ? ` (${tier})` : ""}: ${[name, effort].filter(Boolean).join(" at ")}`
        : `${tier[0].toUpperCase()}${tier.slice(1)} tier, for ${kind}: ${[name, effort].filter(Boolean).join(" at ")}`;
    return { model: chosen ?? model?.id, effort, by, said };
  };

  const choose = (engine: EngineKind, where: string, movedFrom?: Moved): Choice => {
    const { said, ...rest } = pick(engine);
    return { engine, tier, ...rest, why: `${said}. ${where}`, ...(movedFrom ? { movedFrom } : {}) };
  };

  const where = owner?.engine === home ? "as picked" : perry?.engine === home ? "as Perry picked"
    : home === input.preferred ? input.preferredIs ?? "your default engine" : input.currentIs ?? "where it already was";
  // Its own engine, or the default, while that has room.
  if (usable.includes(home) && room(home).state === "room") {
    return choose(home, `On ${ENGINE_LABELS[home]}, ${where}, which has room.`);
  }
  // A compatible engine that is only signed out keeps its selection; an incompatible engine cannot run preparation.
  if (!input.engines.includes(home) && (!lockable || lockable.includes(home))) return choose(home, `On ${ENGINE_LABELS[home]}, ${where}.`);
  if (!eligible.length) return null;
  // A background task given a model (by queue_task or in its chat) runs on that model's engine or not at all
  // (issue #345): it waits for that engine's reported reset, or fails saying none is reported. Refused just now while
  // its windows still show room, nothing says when it opens.
  const picked = work.kind === "task" && !input.attended && eligible.includes(home)
    && (owner?.engine === home && Boolean(owner.model) || owner?.model === undefined && perry?.engine === home && Boolean(perry.model));
  if (picked) {
    // The model as picked, even one the engine no longer lists (it then runs on the engine's default, and says so in `ran`).
    const model = owner?.engine === home && owner.model ? owner.model : perry?.model;
    const kept = `${ENGINE_LABELS[home]} (${model}) was picked for it, so it does not move to another engine`;
    const opens = room(home).state !== "room" && room(home).resetKnown && room(home).until! > now ? room(home).until! : undefined;
    const choice = choose(home, `Kept on ${ENGINE_LABELS[home]}: ${kept}.`);
    if (opens) return { ...choice, wait: { until: opens + RESET_MARGIN_MS, why: `${whyNot(home)}. ${kept}: it waits for ${ENGINE_LABELS[home]}'s reported reset, ${clock(opens, now, timeZone)}.` } };
    // Refused just now by an engine that does report its windows, before a reading after the refusal: it waits the
    // hour a refusal holds an engine, and is routed again on a fresh reading (its reset, or room).
    if (usage[home]?.limits?.windows?.length && (avoid.has(home) || room(home).state === "out")) {
      const until = Math.max(now, room(home).state === "out" && room(home).until! > now ? room(home).until! : now + HIT_HOLD_MS) + RESET_MARGIN_MS;
      return { ...choice, wait: { until, why: `${whyNot(home)}. ${kept}: it waits for ${ENGINE_LABELS[home]}'s next reading of its limits, ${clock(until, now, timeZone)}.` } };
    }
    return { ...choice, fail: `${whyNot(home)}, and ${ENGINE_LABELS[home]} reports no time it resets. ${kept}. Resume it once ${ENGINE_LABELS[home]} has room again.` };
  }
  if (eligible.includes(home) && input.waitForReset && room(home).state === "out" && room(home).resetKnown && room(home).until! > now) {
    const until = room(home).until! + RESET_MARGIN_MS;
    return { ...choose(home, `Waiting for ${ENGINE_LABELS[home]}'s reported usage reset.`), wait: { until, why: `${ENGINE_LABELS[home]} resumes after its usage reset at ${clockAt(until - RESET_MARGIN_MS, timeZone)}.` } };
  }
  if (eligible.includes(home) && owner?.stay && !input.attended) {
    // Refused just now, before its plan says so, it is given the hour a refusal holds an engine.
    const held = room(home).state === "room" ? now + HIT_HOLD_MS : room(home).until ?? now + HIT_HOLD_MS;
    const until = Math.max(now, held) + RESET_MARGIN_MS;
    const choice = choose(home, `Kept on ${ENGINE_LABELS[home]}, as you asked.`);
    return { ...choice, wait: { until, why: `${whyNot(home)}, and you asked to keep it there: it waits until ${clockAt(until, timeZone)}.` } };
  }
  // Elsewhere: the owner's engine when it has room, else the signed-in engine with the most of its plan left.
  const first = (engine: EngineKind) => engine === input.preferred ? 0 : 1;
  const roomy = usable.filter((engine) => room(engine).state === "room")
    .sort((a, b) => first(a) - first(b) || (room(a).used ?? 50) - (room(b).used ?? 50) || byName(a, b));
  if (roomy.length) {
    const to = roomy[0];
    const moved: Moved = { engine: home, ...(pick(home).model ? { model: pick(home).model } : {}), why: whyNot(home) };
    const there = to === input.preferred ? input.preferredIs ?? "your default engine" : "the signed-in engine with the most of its plan left";
    return choose(to, `Moved from ${ENGINE_LABELS[home]} to ${ENGINE_LABELS[to]}, ${there}: ${moved.why}.`, moved);
  }
  // Nowhere has room. A chat stays where it is, and its engine has the last word (a chat refused by it is not
  // moved to one that is out too).
  if (input.attended && eligible.includes(home)) return choose(home, `Every engine is at its plan's limit, so it stays on ${ENGINE_LABELS[home]}.`);
  // Essential, cheap work goes on within ESSENTIAL_CAP: its own engine or the default first, else the least used.
  // Cheap means it stays on the quick tier's model and level: a reminder picked a deeper tier, a model or a level
  // (by the owner or Perry) waits like other background work.
  const cheap = tier === "quick" && owner?.model === undefined && owner?.effort === undefined && !perry?.model && !perry?.effort;
  const essential = !input.attended && cheap && isEssential(work);
  const spare = (engine: EngineKind) => roomOf(engine, usage[engine], now, ESSENTIAL_CAP, timeZone);
  if (essential) {
    const to = usable.filter((engine) => spare(engine).state === "room")
      .sort((a, b) => Number(b === home) - Number(a === home) || first(a) - first(b) || (spare(a).used ?? 50) - (spare(b).used ?? 50) || byName(a, b))[0];
    if (to) {
      const past = `${whyNot(to)}, past the ${BACKGROUND_CAP}% other background work stops at, but ${work.kind === "job" && work.builtin === "heartbeat" ? "the heartbeat" : "a reminder"} is essential and cheap, so it runs within ${ESSENTIAL_CAP}%`;
      if (to === home) return choose(home, `On ${ENGINE_LABELS[home]}, ${where}: ${past}.`);
      const moved: Moved = { engine: home, ...(pick(home).model ? { model: pick(home).model } : {}), why: whyNot(home) };
      return choose(to, `Moved from ${ENGINE_LABELS[home]} to ${ENGINE_LABELS[to]}: ${moved.why}. ${past}.`, moved);
    }
  }
  // Other work waits for the first engine to have room again, by the cap it runs within: one that just refused it, after the hour a refusal holds.
  const held = essential ? spare : room;
  const soonest = eligible.map((engine) => ({
    engine,
    until: avoid.has(engine) && held(engine).state === "room" ? now + HIT_HOLD_MS : held(engine).until ?? now + HIT_HOLD_MS,
  })).sort((a, b) => a.until - b.until || first(a.engine) - first(b.engine) || byName(a.engine, b.engine))[0];
  const until = Math.max(now, soonest.until) + RESET_MARGIN_MS;
  const choice = choose(soonest.engine, `Waited for ${ENGINE_LABELS[soonest.engine]}.`);
  return {
    ...choice,
    // What refused it is said already, by whoever tells of it (jobs.recoverJob, tasks.recoverTask): the others are why it waits.
    wait: { until, why: `No engine has room: ${(usable.length ? usable : eligible).map(whyNot).join("; ")}. It runs at ${clockAt(until, timeZone)}, when ${ENGINE_LABELS[soonest.engine]} has room again.` },
  };
}

/**
 * The engine for work that must be locked down (no shell, files or computer):
 * the one the owner chose for it, else their default engine when that can be
 * locked down. Never one Perry picks: with neither, undefined, and the owner
 * is asked (GUEST_ENGINE_ASK).
 */
export function lockedEngine(chosen: EngineKind | undefined, preferred: EngineKind | undefined, lockable: EngineKind[]): EngineKind | undefined {
  return chosen ?? (preferred && lockable.includes(preferred) ? preferred : undefined);
}

/** Said to the owner when no engine is chosen for chats with other people, and the default can't be locked down. */
export const guestEngineAsk = (lockable: EngineKind[], preferred?: EngineKind) =>
  `${preferred ? `${ENGINE_LABELS[preferred]}, your default engine, can't be locked down. ` : ""}Pick an engine for chats with other people in Settings → Engines. ${lockable.length ? `Only ${named(lockable)} can be locked down.` : "None that can be locked down is installed on a computer that is online."}`;

/** Engines by name, as a sentence has them: "Codex and Claude Code". */
const named = (engines: EngineKind[]) => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(engines.map((engine) => ENGINE_LABELS[engine]));

/**
 * A turn in a chat with someone else (issue #200): routed as an owner's chat
 * is, but only among the engines that can be locked down for it
 * (`lockable`: no shell, files or computer, only Perry's guest tools). The
 * engine the owner chose for such chats (`guest`), else their default engine
 * while it is one that can be locked down, and has room; when it has none,
 * the lockable signed-in engine with the most of its plan left. With neither
 * chosen, or none signed in or with room, there is no turn: `none` says why,
 * for the owner. Perry never picks an engine the owner did not choose to
 * start with.
 */
export type GuestInput = Omit<RouteInput, "work" | "attended" | "perry" | "current" | "currentIs" | "preferredIs"> & {
  /** Engines that can be locked down on the chat's computers, signed in or not. */
  lockable: EngineKind[];
  /** The engine the owner chose for chats with other people (installation.guestEngine). */
  guest?: EngineKind;
};

export function routeGuest(input: GuestInput): Choice | { none: string } {
  const { lockable, now, timeZone } = input;
  const label = (engine: EngineKind) => ENGINE_LABELS[engine];
  const list = (engines: EngineKind[]) => engines.map(label).join(", ") || "none";
  const usable = input.engines.filter((engine) => lockable.includes(engine));
  const avoid = new Set(input.avoid ?? []);
  const room = (engine: EngineKind) => roomOf(engine, input.usage[engine], now, 100, timeZone);
  const open = usable.filter((engine) => !avoid.has(engine));
  const asked = "Chats with other people need an engine that can be locked down (no shell, files or computer)";
  const chosen = lockedEngine(input.guest, input.preferred, lockable);
  if (!chosen) return { none: guestEngineAsk(lockable, input.preferred) };
  const choose = "Pick another engine for chats with other people in Settings → Engines.";
  // The chosen engine is not here to answer: said first, so the engine that is not the owner's choice is not blamed.
  const absent = usable.includes(chosen) ? "" : `${label(chosen)}, the engine for chats with other people, isn't signed in on a computer that is online. `;
  if (!open.length) {
    const why = !input.engines.length ? "No engine is signed in on a computer that is online"
      : !usable.length ? `None of the signed-in engines (${list(input.engines)}) can be locked down. Only ${named(lockable)} can`
        : `${list(usable)} refused it for a plan's limit`;
    return { none: `${absent}${why}. ${choose}` };
  }
  const among = (engine?: EngineKind) => engine && usable.includes(engine) ? engine : undefined;
  const preferred = among(chosen);
  // With the chosen engine not among them, the lockable engine with the most of its plan left is where it starts.
  const roomiest = [...open].sort((a, b) => (room(a).state === "out" ? 1 : 0) - (room(b).state === "out" ? 1 : 0)
    || (room(a).used ?? 50) - (room(b).used ?? 50) || byName(a, b))[0];
  const owner = input.owner?.engine && usable.includes(input.owner.engine) ? input.owner : input.owner?.effort ? { effort: input.owner.effort } : undefined;
  // It follows the chosen engine as a phone chat follows the default: the engine it was last moved to is not kept.
  const current = preferred ? undefined : roomiest;
  const choice = route({
    ...input, work: { kind: "chat" }, attended: true, engines: usable, owner, current, preferred,
    preferredIs: input.guest ? "the engine you chose for chats with other people" : "your default engine",
    currentIs: "the one that can be locked down with the most of its plan left",
  });
  if (!choice) return { none: `${absent}${asked}, and none is signed in. ${choose}` };
  // Every lockable engine is used up: a turn there would only be refused.
  const left = room(choice.engine);
  if (left.state === "out" || avoid.has(choice.engine)) return { none: `${absent}${asked}. ${left.why ?? `${label(choice.engine)} refused it for its plan's limit`}, and no other engine that can be locked down has room. ${choose}` };
  // Lockable engines passed over for their plan, which the move (if any) does not say already.
  const passed = usable.filter((engine) => engine !== choice.engine && engine !== choice.movedFrom?.engine && (avoid.has(engine) || room(engine).state === "out"))
    .map((engine) => avoid.has(engine) ? `${label(engine)} refused it for its plan's limit` : room(engine).why);
  const why = `Chats with other people run only where they can be locked down (no shell, files or computer): ${list(usable)}. ${choice.why}${passed.length ? ` ${passed.join("; ")}.` : ""}`;
  return { ...choice, why };
}

/** The rule in a few lines, for the agent's list_engines and the run's details. */
export const ROUTING_RULE = [
  "Tiers: quick (chat names, reviews, the heartbeat, reminders) runs an engine's fastest model at low; standard (chats, recurring and event jobs, the daily summary, short background tasks) its default model at its default level; deep (background tasks with a long brief, memory consolidation) its strongest at high.",
  `The engine is the work's own (a model picked for it, or its chat's engine), else the owner's default engine, while it has room. Background work leaves an engine at ${BACKGROUND_CAP}% of any window for the default engine if that has room, else the signed-in engine with the most of its plan left, and waits for the first reset when every engine is past it; the heartbeat and reminders, essential and cheap, go on up to ${ESSENTIAL_CAP}% instead of waiting. Main web chats wait for their selected engine's reported reset and resume automatically; when no reset is known, another signed-in engine can answer. With no default engine chosen, Perry asks the owner to choose one rather than picking.`,
  "The owner's pick wins over Perry's, and Perry's over the tier's.",
  "Chats with other people run only on engines that can be locked down (no shell, files or computer), on the engine the owner chose for them (else the default engine, when it can be locked down), routed the same way among them; with neither, Perry asks the owner to choose one. Engines tied on plan left go by the owner's choice, then by name.",
].join(" ");

/** What a run was given, in a few words: "Grok Build · grok-fake-heavy at high". */
export const routeLabel = (route: { engine: EngineKind; model?: string; effort?: string }) =>
  `${ENGINE_LABELS[route.engine]}${route.model ? ` · ${[route.model, route.effort].filter(Boolean).join(" at ")}` : ""}`;

/** Who picked what a run was given, as its details say it. */
export const PICKED_BY: Record<"owner" | "perry" | "auto", string> = { owner: "Your pick", perry: "Perry's pick", auto: "Picked by the kind of work" };
