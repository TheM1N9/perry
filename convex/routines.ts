import { createHash } from "node:crypto";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { zoneOf } from "./jobs";
import { assertDashboardKey } from "./lib/auth";
import { dayOf } from "./lib/jobUsage";
import { noticeLive, noticeOn } from "./lib/notices";
import { clip } from "./lib/plain";
import { standingLike } from "./lib/provenance";
import { availableSkillName, createPersonalSkill } from "./lib/skills";
import { secretIn } from "./pages";
import { ownerChat } from "./taskDecisions";

const DAY = 86_400_000;
const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Ask = { text: string; at: number; runId?: Id<"runs">; chatId: Id<"conversations"> };
type Offer = NonNullable<Doc<"sent">["offer"]>;

// Match the owner's words, keeping negations, names and numbers. Never generalize a
// particular recipient, date or amount into an instruction for the next run.
function intent(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(please|could you|would you|can you|perry|the|my|for me|thanks)\b/g, " ").trim().replace(/\s+/g, " ");
}

// A conservative first pass. The actual enforcement for a learned job is the
// runner's preparation sandbox and the read-only tool list, even after edits.
function suitable(text: string) {
  // standingLike already covers send, pay, transfer, forward and delete.
  return !standingLike(text) && !/[<>`$\p{Cf}]|https?:|\b(?:sending|paying|deleting|reply|post|message|text|buy|purchase|order|charge|remove|erase|trash|purge|drop|destroy|wipe|cancel|unsubscribe|refund|submit|invite|schedule|automate|bypass|without approval)\b/iu.test(text);
}

function timing(asks: Ask[], ends: number[], clock: Intl.DateTimeFormat, zone: string) {
  // Count distinct calls and dates, never a burst of retries.
  const calls = new Set(asks.map(({ at }) => ends.find(end => at >= end && at - end <= 30 * 60_000)).filter(end => end !== undefined));
  if (calls.size >= 3 && calls.size >= asks.length * 0.75) return { when: "after meetings", start: "when each meeting’s notes are ready" };

  const days = new Map(asks.map(ask => [dayOf(ask.at, zone), clock.format(ask.at)]));
  if (days.size < 3) return;
  const dates = [...days.keys()].map(day => Date.parse(day));
  const weekday = new Date(dates[0]).getUTCDay();
  const weekly = dates.every(date => new Date(date).getUTCDay() === weekday);
  const recent = dates.slice(0, 3);
  const times = [...days.values()].sort();
  const time = times[Math.floor(times.length / 2)];
  const minutes = (value: string) => {
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
  };
  const middle = minutes(time);
  let on: string;
  let repeat: string;
  if (weekly && recent[0] - recent[2] === 14 * DAY) {
    on = String(weekday);
    repeat = `every ${WEEK[weekday]}`;
  } else {
    if (minutes(times[times.length - 1]) - minutes(times[0]) > 60) return;
    const weekdays = dates.every(date => ![0, 6].includes(new Date(date).getUTCDay()));
    if (!recent.slice(1).every((date, i) => recent[i] - date === (weekdays && new Date(date).getUTCDay() === 5 ? 3 : 1) * DAY)) return;
    on = weekdays ? "1-5" : "*";
    repeat = weekdays ? "every weekday" : "every day";
  }
  return { when: repeat, start: `at ${time} local time`, schedule: `${middle % 60} ${Math.floor(middle / 60)} * * ${on}` };
}

// Split explicit transitions only. “The second report” is still one request.
const BREAK = /\n+|[.;,]\s+(?=(?:second|third|next)\b)|[.;,]?\s+(?:and\s+)?(?=(?:then|finally|lastly|after that)\b)/i;
const STEP = /^(?:(?:step\s*)?\d+[.):]|first|second|third|then|next|finally|lastly|after that)[:,.-]?\s+/i;

/** Only consecutive, explicitly connected instructions in the same conversation.
 * A new subject or a long gap ends a walkthrough. Never include replies or tool output. */
function workflow(asks: Ask[]) {
  let steps: string[] = [];
  let sources: Ask[] = [];
  let completed: { steps: string[]; sources: Ask[] } | undefined;
  const finish = () => {
    // A single “if … then …” sentence is not a walkthrough. Two steps
    // need either separate turns or an explicit first step.
    const explicit = sources.length > 1 || STEP.test(sources[0]?.text ?? "");
    if (steps.length >= (explicit ? 2 : 3) && steps.length <= 8) completed = { steps, sources };
    steps = [];
    sources = [];
  };
  for (const ask of asks) {
    const parts = ask.text.length > 2000 ? [] : ask.text.split(BREAK).map(part => part.trim());
    if (ask.at - (sources[sources.length - 1]?.at ?? 0) > 60 * 60_000) finish();
    const first = parts[0] ?? "";
    if (!STEP.test(first) || /^(?:first|(?:step\s*)?1[.):])/i.test(first)) finish();
    else if (!steps.length) continue; // Never pick up in the middle of a rejected walkthrough.
    sources.push(ask);
    for (const part of parts) {
      const step = part.replace(STEP, "").trim();
      if (!step || step.length > 240 || !suitable(step) || (steps.length && !STEP.test(part))) {
        steps = [];
        sources = [];
        break;
      }
      steps.push(step);
    }
    if (/^(?:finally|lastly)\b/i.test(parts[parts.length - 1])) finish();
  }
  finish();
  if (!completed) return;
  const walk = completed.steps;
  if (new Set(walk).size !== walk.length) return;
  const name = intent(walk[0]).replace(/[^a-z0-9]+/g, "-").slice(0, 56).replace(/^-|-$/g, "");
  if (!name) return;
  const variables = [...new Set(walk.join(" ").match(/\{[\w -]+\}/g))];
  const inputs = variables.join(", ") || walk[0].replace(/^\w+\s+(?:the |my )?/i, "").replace(/[.?!]+$/, "");
  return { offer: { kind: "skill" as const, name, inputs, steps: walk }, sources: completed.sources };
}

// A forwarded message can have role "user" too. Only a turn that started
// with the owner's own words gets ownerTasks at claim time (#351). Look up
// candidates only. A connector read later does not taint the initial ask.
async function ownerRequests(ctx: MutationCtx, sources: Ask[]) {
  const verified: Ask[] = [];
  for (const source of sources) {
    const run = source.runId;
    if (!run) continue;
    const turn = await ctx.db.query("codexTurns").withIndex("by_run", q => q.eq("runId", run)).order("desc").first();
    if (turn?.ownerTasks && turn.conversationId === source.chatId && turn.status === "done" && !turn.stopped && turn.prompt.trim() === source.text) {
      verified.push(source);
    }
  }
  return verified;
}

// Notices expire. Remember only the digest after that, even for a dismissal,
// a removed skill or a job the owner later deletes.
async function propose(ctx: MutationCtx, identity: string, offer: Offer, timing?: { when: string; start: string }) {
  const digest = createHash("sha256").update(identity).digest("hex");
  if (await ctx.db.query("routineOffers").withIndex("by_digest", q => q.eq("digest", digest)).first()) return false;
  if (await secretIn(ctx, offer.kind === "job" ? offer.prompt : offer.steps.join("\n"))) return false;
  if (offer.kind === "skill") offer.name = availableSkillName(offer.name);
  const text = offer.kind === "skill" ? `Save this as a skill?\n$${offer.name} · ${offer.steps.length} steps`
    : `You ask for this ${timing?.when}. Should I do it for you ${timing?.start}?\n“${offer.prompt}” · Read-only`;
  // In-app only. The owner's words should never be forwarded to a messaging app.
  const recorded = await ctx.runMutation(internal.notify.recordNotice, { kind: "headsUp", key: `routine:${digest}`, text });
  if (!recorded) return false;
  await ctx.db.patch(recorded.id, { offer });
  await ctx.db.insert("routineOffers", { digest });
  return true;
}

export const sweep = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    const install = await ctx.db.query("installation").first();
    if (install?.paused?.at || !noticeOn(install?.notices, "headsUp")) return;
    const now = Date.now();
    const since = now - 42 * DAY;
    const zone = zoneOf(install);
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    // Projects keep their own instructions and history. Don't turn them into global skills.
    const chats = await ctx.db.query("conversations").withIndex("by_project", q => q.eq("projectId", undefined).gte("lastMessageAt", since)).order("desc").take(100);
    const groups = new Map<string, Ask[]>();
    let skillOffered = false;
    for (const chat of chats) {
      if (chat.project || chat.parentConversationId || chat.providerAgent || chat.branchedFromMessageId || !await ownerChat(ctx, chat._id)) continue;
      const thread = ctx.db.normalizeId("agentThreads", chat.threadId);
      if (!thread) continue;
      const rows = await ctx.db.query("agentMessages").withIndex("by_thread_order", q => q.eq("threadId", thread))
        .filter(q => q.eq(q.field("message.role"), "user")).order("desc").take(40);
      const asks = rows.filter(row => row._creationTime >= since).reverse()
        .map(row => ({ chatId: chat._id, at: row._creationTime, text: row.message.content.trim(), runId: row.runId }));
      if (!skillOffered && asks.length && asks[asks.length - 1].at >= now - 2 * DAY && !chat.pendingTurns) {
        const walk = workflow(asks.filter(ask => ask.at >= now - 2 * DAY));
        if (walk && (await ownerRequests(ctx, walk.sources)).length === walk.sources.length) {
          const { steps } = walk.offer;
          skillOffered = await propose(ctx, `skill:${steps.map(intent).join("|")}`, walk.offer);
        }
      }
      for (const ask of asks) {
        if (!ask.runId || ask.text.length < 10 || ask.text.length > 200 || /[\r\n]/.test(ask.text) || STEP.test(ask.text)) continue;
        const key = intent(ask.text);
        if (key.length < 9 || !key.includes(" ") || /^(?:how are you|good (morning|afternoon|evening)|thank you|keep going|continue|yes|no)\b/.test(key)) continue;
        const group = groups.get(key) ?? [];
        group.push(ask);
        groups.set(key, group);
      }
    }
    const repeated = [...groups].filter(([, asks]) => asks.length >= 3);
    if (!repeated.length) return;
    const meetings = await ctx.db.query("meetings").withIndex("by_status", q => q.eq("status", "done").gte("startedAt", since)).order("desc").take(120);
    const ends = meetings.flatMap(row => row.endedAt ? [row.endedAt] : []);
    const scheduled = new Set((await ctx.db.query("jobs").collect()).map(job => intent(job.prompt)));
    for (const [key, asks] of repeated) {
      asks.sort((a, b) => b.at - a.at);
      if (asks[0].at < now - 7 * DAY || !asks.every(ask => suitable(ask.text)) || scheduled.has(key)) continue;
      // A failed attempt before a successful retry should not veto a whole
      // month of requests. Count only verified messages toward the cadence.
      const verified = await ownerRequests(ctx, asks);
      if (verified.length < 3 || verified[0].at < now - 7 * DAY) continue;
      const at = timing(verified, ends, clock, zone);
      if (!at) continue;
      const prompt = verified[0].text;
      if (await propose(ctx, `job:${key}`, { kind: "job", prompt, schedule: at.schedule }, at)) break;
    }
  },
});

/** The client can accept only the exact proposal Perry showed. Checking and
 * dismissing in the creation transaction also handles two tabs saying yes. */
export const accept = mutation({
  args: { key: v.string(), id: v.id("sent") },
  handler: async (ctx, args): Promise<string> => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row?.offer || !await noticeLive(ctx, row)) throw new Error("That offer is no longer open.");
    const offer = row.offer;
    await ctx.db.patch(row._id, { dismissedAt: Date.now() });
    if (offer.kind === "skill") return createPersonalSkill(offer);
    // The owner may have scheduled it manually since this notice appeared.
    const existing = (await ctx.db.query("jobs").collect()).find(job => intent(job.prompt) === intent(offer.prompt));
    if (existing) return existing._id;
    const result = await ctx.runMutation(internal.jobs.create, {
      name: clip(offer.prompt, 80), prompt: offer.prompt, routine: true,
      ...(offer.schedule ? { schedule: offer.schedule } : { trigger: { kind: "meeting" as const, label: "After each meeting’s notes are ready" } }),
    });
    if (!result.id) throw new Error(result.error);
    return result.id;
  },
});
