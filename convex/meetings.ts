import { observe } from "./rhythm";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { calendarItems, calendarPage, checkTemplate, chatRequestId, guidanceOf, joinable, meetingsIn, nameSegments, onlyAttendee, snippetAround, speakerName, templateChoices, templateOf, transcriptText, withSpeakers, wordsOf, writtenUp, TEMPLATES_MAX, TYPED_HEADING, type CustomTemplate, type MeetingTemplate, type Speakers, type TemplateChoice, type TypedMark, type Upcoming } from "./lib/meetings";
import { learnWords, localWords, styleNotes } from "./writing";
import { attendeeLines, indexMeeting, learnGuests, ownerEmails, withoutOwner } from "./people";
import { decisionsIn, sameMeetings } from "./lib/brief";
import { noteHref } from "./lib/notes";
import { timezoneOf, zoneOf } from "./jobs";
import { noticeOn, noticeSaid } from "./lib/notices";
import { clip } from "./lib/plain";
import { insertPage, removePage, scrubbed, writePage } from "./pages";
import { pausedAt } from "./pause";
import { authenticate } from "./runner";
import { vEngine } from "./schema";
import type { EngineKind } from "./lib/engines";
import { insert as insertTodo, runningPets } from "./todos";

/**
 * Meetings: calls the desktop pet listened to, Granola's way. Nothing joins the
 * call; the pet hears the computer's sound and the microphone (pet/listen.js),
 * Whisper writes it down there, and the words come here as they are made. When
 * the owner stops, a runner writes up the page from the transcript and what they
 * typed, using the same answer-only turn that names chats (runner/title.ts).
 *
 * What is said on a call is someone else's words, so:
 * - the write-up's turn has no tools at all, so nothing said can make it do anything;
 * - its lines are saved as from outside (pages.ts, origin "tool"), and never read
 *   as what the owner told Perry; secrets are left out of it (pages.scrubbed);
 * - reading a transcript from a chat counts as reading from outside (mcp.ts);
 * - only the owner starts listening. No tool of Perry's can.
 *
 * The transcript is kept until the meeting is deleted. Sound is never sent here.
 */

/** A pet this quiet was cut off: what it sent is written up. */
const CUT_OFF_MS = 5 * 60_000;
/** The dashboard's "Listen" waits this long for a pet to take it. */
const ASK_WAIT_MS = 45_000;
/** A runner this long writing one up went away. */
const CLAIM_MS = 15 * 60_000;
const MOST_ATTEMPTS = 3;
/** A meeting no runner could write up by then says so, rather than saying "writing" for ever. */
const WRITING_TTL_MS = 24 * 60 * 60_000;
/** The calendar is read this far ahead. */
const LOOK_AHEAD_MS = 24 * 60 * 60_000;
/** A follow-up draft nobody wrote by then (counted from when a runner took it, else from when it was asked for) says so, rather than saying "writing" for ever. */
const FOLLOW_UP_TTL_MS = 15 * 60_000;
/** "Started by mistake?" can throw away a meeting that ended this recently, and none older. */
const DISCARD_MS = 10 * 60_000;
/** A phone's recording whose pieces are still being written down is given this long without one finishing. */
const PIECES_STALL_MS = 30 * 60_000;
/** Notes written this recently are announced by the pet that recorded them. */
const ANNOUNCE_MS = 10 * 60_000;

const vKey = v.string();
const vDevice = v.optional(v.id("petDevices"));

export type MeetingSummary = {
  id: Id<"meetings">; title: string; status: Doc<"meetings">["status"]; startedAt: number; endedAt?: number; segments: number; error?: string; noteId?: Id<"notes">; preview?: string;
};
export type MeetingView = MeetingSummary & {
  summary: string; thoughts: string;
  joinUrl?: string; attendees?: string[]; template: MeetingTemplate; heard?: { mic: boolean; system: boolean; systemWhy?: string }; droppedMs?: number; stopAsked: boolean;
  actions: Array<{ text: string; owner?: string; quote?: string; at?: number; added: boolean }>;
  /** The last follow-up email drafted from these notes, kept so reopening shows it. While it is being written again, the earlier draft stays. */
  followUp?: { state: "writing" | "done" | "failed"; at: number; subject?: string; body?: string; error?: string };
  /** The owner changed the page since the last write-up, so writing it again would replace that. */
  editedSince: boolean;
  /** Time left on someone's write-up, for "waiting for an engine". */
  writingSince?: number;
};
/** `speaker` and `name` are there once voices were told apart: `name` is what the line is labelled with ("Speaker 2", "Priya", "You"). */
export type MeetingSegment = { seq: number; source: "you" | "them"; startMs: number; endMs: number; text: string; speaker?: string; name?: string };
/** One voice for the transcript's rename menu. */
export type SpeakerView = {
  id: string; label: string; named: boolean; source: "you" | "them"; recognised: boolean; suggested?: string;
  /** The name is the calendar's (the one other invitee), not one that was given: there is nothing to clear. */
  calendar: boolean;
  /** How many lines this voice said, and the first of them. */
  lines: number; sample: string;
};
export type SpeakersView = { speakers: SpeakerView[]; attendees: string[]; written: boolean };
export type PetMeetings = {
  /** The dashboard's "Listen", waiting for this pet. */
  asked?: { id: Id<"meetings">; title: string };
  /** This pet's meeting, and whether Stop was pressed in the dashboard. */
  listening?: { id: Id<"meetings">; title: string; stopAsked: boolean };
  /** This pet's meeting whose notes were written last, lately: "Your notes are ready". */
  written?: { id: Id<"meetings">; title: string; at: number; clear: boolean };
  /** Calendar meetings still to come or just started, soonest first. */
  upcoming: Array<{ eventId: string; title: string; startsAt: number; endsAt: number; joinUrl?: string; attendees?: string[] }>;
  headsUp: boolean;
  notice: boolean;
  /** The language speech is written down in, for talking to the pet too. */
  language: string;
};

const summaryOf = (meeting: Doc<"meetings">): MeetingSummary => ({
  id: meeting._id, title: meeting.title, status: meeting.status, startedAt: meeting.startedAt, segments: meeting.segments,
  ...(meeting.endedAt ? { endedAt: meeting.endedAt } : {}), ...(meeting.error ? { error: meeting.error } : {}), ...(meeting.noteId ? { noteId: meeting.noteId } : {}),
});

const segmentsOf = (ctx: { db: QueryCtx["db"] }, meetingId: Id<"meetings">) => ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", meetingId)).collect();

/** "Call, Nov 4, 3:15 PM", on the owner's clock. */
async function defaultTitle(ctx: { db: QueryCtx["db"] }, at: number): Promise<string> {
  const timeZone = await timezoneOf(ctx);
  return `Call, ${new Date(at).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

/** Listening is over: written up if there is anything to write up from. */
async function closeOut(ctx: MutationCtx, meeting: Doc<"meetings">, error?: string) {
  const now = Date.now();
  const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
  const anything = meeting.segments > 0 || Boolean(note?.content.trim());
  await ctx.db.patch(meeting._id, {
    status: anything ? "writing" : "failed",
    endedAt: now, aliveAt: now, stopAsked: undefined, attempts: 0, claimedAt: undefined,
    error: error ?? (anything ? undefined : "Perry didn't hear anything on this call. Check that sound was playing and the microphone was on."),
  });
  if (anything) {
    await indexMeeting(ctx, meeting._id);
    const recent = await ctx.db.query("meetingSegments").withIndex("by_meeting", q => q.eq("meetingId", meeting._id)).order("desc").take(24);
    await learnWords(ctx, [meeting.title, ...recent.map(s => s.text)].join(" ").slice(0, 4000));
  }
}

async function mine(ctx: { db: QueryCtx["db"] }, id: Id<"meetings">): Promise<Doc<"meetings">> {
  const meeting = await ctx.db.get(id);
  if (!meeting) throw new Error("This meeting was deleted.");
  return meeting;
}

/** The templates the owner wrote. */
const customTemplates = async (ctx: { db: QueryCtx["db"] }): Promise<CustomTemplate[]> => (await ctx.db.query("installation").first())?.meetingTemplates ?? [];

/** A finished page split into what Perry wrote and what the owner typed, as `get` shows them. */
function sectionsOf(meeting: Doc<"meetings">, content: string): { summary: string; thoughts: string } {
  const written = meeting.writtenRevision !== undefined;
  const divider = `\n\n## ${TYPED_HEADING}\n\n`;
  const exact = meeting.typed?.trim() ? content.indexOf(`${divider}${meeting.typed.trim()}`) : -1;
  const boundary = exact >= 0 ? exact : meeting.typed?.trim() ? content.indexOf(divider) : -1;
  return {
    summary: written ? (boundary >= 0 ? content.slice(0, boundary) : content) : "",
    thoughts: written ? (boundary >= 0 ? content.slice(boundary + divider.length).trim() : meeting.typed ?? "") : content,
  };
}

// --- The pet ---------------------------------------------------------------------------------------

/**
 * This pet starts listening: a new meeting and its page, or the one the
 * dashboard asked for. One left open by a pet that was cut off is closed first.
 */
export const start = mutation({
  args: {
    key: vKey, device: vDevice, title: v.optional(v.string()), eventId: v.optional(v.string()), joinUrl: v.optional(v.string()), askedId: v.optional(v.id("meetings")),
  },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const install = await ctx.db.query("installation").first();
    const speech = install?.meetingSpeech ?? { provider: "local" as const, model: "small" as const, language: "en", vocabulary: "" };
    // Who said what is told apart on the pet's computer; `memory` is whether it may also know voices it was told the names of.
    const speakers = { diarize: true, memory: install?.meetingVoiceMemory !== false };
    const localSpeech = speech.provider === "local" ? { ...speech, vocabulary: await localWords(ctx) } : speech;
    for (const open of await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).collect()) {
      if (open.device === args.device && !open.phone) await closeOut(ctx, open, "Perry was cut off before this call ended, so this is what he heard until then.");
    }
    const asked = args.askedId ? await ctx.db.get(args.askedId) : null;
    if (args.askedId && (asked?.status !== "asked" || asked.device !== args.device)) throw new Error("This listening request has expired.");
    const eventId = args.eventId ?? asked?.eventId;
    const event = eventId ? await ctx.db.query("upcomingMeetings").withIndex("by_event", (q) => q.eq("eventId", eventId)).first() : null;
    if (event) await ctx.db.patch(event._id, { dismissedAt: now });
    const given = (args.title ?? event?.title)?.trim().slice(0, 160);
    const title = given || asked?.title || await defaultTitle(ctx, now);
    const fields = {
      speech,
      status: "listening" as const, device: args.device, startedAt: now, aliveAt: now, segments: 0,
      noteId: asked?.noteId ?? await insertPage(ctx, { title, content: "", author: { by: "owner" } }),
      ...(given || asked?.named ? { named: true } : {}),
      ...(event ? { eventId: event.eventId } : {}),
      ...(event?.attendees ? { attendees: event.attendees, attendeeEmails: event.attendeeEmails } : {}),
    };
    const joinUrl = joinable(args.joinUrl ?? event?.joinUrl);
    if (asked?.status === "asked") {
      await ctx.db.patch(asked._id, { ...fields, ...(joinUrl ? { joinUrl } : {}) });
      return { id: asked._id, title, startedAt: now, speech: localSpeech, speakers };
    }
    const id = await ctx.db.insert("meetings", { title, ...fields, ...(joinUrl ? { joinUrl } : {}) });
    return { id, title, startedAt: now, speech: localSpeech, speakers };
  },
});

/** Which sides it could hear, once it knows. */
export const heard = mutation({
  args: { key: vKey, device: vDevice, id: v.id("meetings"), mic: v.boolean(), system: v.boolean(), systemWhy: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (meeting && meeting.device === args.device && !meeting.phone && meeting.status === "listening") {
      await ctx.db.patch(args.id, { heard: { mic: args.mic, system: args.system, ...(args.systemWhy && !args.system ? { systemWhy: args.systemWhy.slice(0, 40) } : {}) } });
    }
    return null;
  },
});

/** Still listening; `gone` when the owner deleted it meanwhile, which stops the pet. */
export const alive = mutation({
  args: { key: vKey, device: vDevice, id: v.id("meetings") },
  handler: async (ctx, args): Promise<{ gone: boolean }> => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.device !== args.device || meeting.phone || meeting.status !== "listening") return { gone: true };
    if (meeting.status === "listening") await ctx.db.patch(args.id, { aliveAt: Date.now() });
    return { gone: false };
  },
});

/** What was just said. Sent again after a failure, the same words are only saved once. */
export const appendSegments = mutation({
  args: {
    key: vKey, device: vDevice, id: v.id("meetings"), droppedMs: v.optional(v.number()),
    segments: v.array(v.object({ seq: v.number(), source: v.union(v.literal("you"), v.literal("them")), speaker: v.optional(v.string()), startMs: v.number(), endMs: v.number(), text: v.string() })),
    /** Voices met in these segments, and the names a remembered voice gave them (pet/listen.js). */
    speakers: v.optional(v.record(v.string(), v.object({ name: v.optional(v.string()), recognised: v.optional(v.boolean()) }))),
  },
  handler: async (ctx, args): Promise<{ gone: boolean }> => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.device !== args.device || meeting.phone || meeting.status !== "listening") return { gone: true };
    let added = 0;
    const heard: Record<string, { source?: "you" | "them"; name?: string; recognised?: boolean }> = {};
    for (const segment of args.segments) {
      const text = segment.text.trim().slice(0, 4000);
      if (!text) continue;
      if (segment.speaker && !/^s\d{1,4}$/.test(segment.speaker)) throw new Error("Invalid speaker.");
      if (segment.speaker) heard[segment.speaker] = { source: segment.source };
      const existing = await ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", args.id).eq("seq", segment.seq)).first();
      if (existing) continue;
      await ctx.db.insert("meetingSegments", { ...segment, text, meetingId: args.id });
      added += 1;
    }
    // What the cloud saved before the pet knew who it was: the same line, now with its speaker.
    for (const segment of args.segments) {
      if (!segment.speaker) continue;
      const existing = await ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", args.id).eq("seq", segment.seq)).first();
      if (existing && !existing.speaker) await ctx.db.patch(existing._id, { speaker: segment.speaker });
    }
    for (const [id, who] of Object.entries(args.speakers ?? {})) heard[id] = { ...heard[id], ...who };
    const speakers = Object.keys(heard).length ? withSpeakers(meeting.speakers, heard) : meeting.speakers;
    await ctx.db.patch(args.id, { segments: meeting.segments + added, aliveAt: Date.now(), ...(speakers ? { speakers } : {}), ...(args.droppedMs ? { droppedMs: args.droppedMs } : {}) });
    return { gone: false };
  },
});

/** Everything heard is written down: over to a runner for the write-up. */
export const finish = mutation({
  args: { key: vKey, device: vDevice, id: v.id("meetings"), droppedMs: v.optional(v.number()), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.device !== args.device || meeting.phone || meeting.status !== "listening") return null;
    if (args.droppedMs) await ctx.db.patch(args.id, { droppedMs: args.droppedMs });
    await closeOut(ctx, meeting, args.error?.slice(0, 500));
    return null;
  },
});

/** It could not hear anything after all: nothing happened, so nothing is left behind. */
export const abandon = mutation({
  args: { key: vKey, device: vDevice, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (meeting && meeting.device === args.device && !meeting.phone && meeting.status === "listening") await removeMeeting(ctx, args.id);
    return null;
  },
});

// --- The phone -------------------------------------------------------------------------------------

/**
 * The owner records a meeting on their phone, microphone only (a phone cannot hear what other apps play). It is sent in
 * pieces of a few minutes (phonePiece), so a long meeting is written down as it goes and one lost piece loses only itself.
 * No pet is involved; `phone` keeps the pets' own calls away from the row.
 */
export const startPhone = mutation({
  args: { key: vKey, title: v.optional(v.string()) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const speech = (await ctx.db.query("installation").first())?.meetingSpeech ?? { provider: "local" as const, model: "small" as const, language: "en", vocabulary: "" };
    // One left open by a phone that went away is closed first, so it is written up and not left "recording".
    for (const open of await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).collect()) {
      if (!open.phone || open.phone.finishing) continue;
      // Pieces still being written down: the old one closes with the last of them, as when Stop is pressed.
      if (open.phone.pending > 0) await ctx.db.patch(open._id, { phone: { ...open.phone, finishing: true } });
      else await closeOut(ctx, open, "The phone started another recording before this one ended, so this is what was written down until then.");
    }
    const given = args.title?.trim().slice(0, 160);
    const title = given || await defaultTitle(ctx, now);
    const noteId = await insertPage(ctx, { title, content: "", author: { by: "owner" } });
    const id = await ctx.db.insert("meetings", {
      title, speech, status: "listening", startedAt: now, aliveAt: now, segments: 0, noteId, ...(given ? { named: true } : {}),
      phone: { pending: 0 }, heard: { mic: true, system: false, systemWhy: "phone" },
    });
    return { id, title, startedAt: now };
  },
});

/** Still recording; `stopAsked` when Stop was pressed in the dashboard, `gone` when it was deleted, and `closed` when Perry closed it out (what was sent is kept). */
export const phoneAlive = mutation({
  args: { key: vKey, id: v.id("meetings") },
  handler: async (ctx, args): Promise<{ gone: boolean; closed: boolean; stopAsked: boolean }> => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting?.phone) return { gone: true, closed: false, stopAsked: false };
    if (meeting.status !== "listening") return { gone: false, closed: true, stopAsked: false };
    await ctx.db.patch(args.id, { aliveAt: Date.now() });
    return { gone: false, closed: false, stopAsked: meeting.stopAsked === true };
  },
});

/** A piece of the recording has been uploaded (to an address from dashboard.generateUploadUrl): written down in the background. */
export const addPhonePiece = mutation({
  args: { key: vKey, id: v.id("meetings"), piece: v.number(), startMs: v.number(), durationMs: v.number(), storageId: v.id("_storage") },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    // A refused piece's upload is not kept (the sound of a meeting is never left in storage), and the refusal is
    // returned rather than thrown: a thrown error would roll the delete back. The phone does not send it again.
    const refuse = async (why: string) => { await ctx.storage.delete(args.storageId).catch(() => {}); return why; };
    if (!meeting?.phone || meeting.status !== "listening") return refuse("This recording has ended.");
    if (!Number.isSafeInteger(args.piece) || args.piece < 0 || args.piece > 999 || args.startMs < 0 || args.durationMs < 500 || args.durationMs > 12 * 60_000) return refuse("Invalid recording piece.");
    await ctx.db.patch(args.id, { phone: { ...meeting.phone, pending: meeting.phone.pending + 1 }, aliveAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.speech.phonePiece, { id: args.id, piece: args.piece, startMs: args.startMs, durationMs: args.durationMs, storageId: args.storageId });
    return null;
  },
});

/** A piece is written down (or could not be): its words are saved once, and a stopped recording closes with its last. */
export const phonePieceDone = internalMutation({
  args: {
    id: v.id("meetings"), piece: v.number(), droppedMs: v.optional(v.number()),
    segments: v.array(v.object({ seq: v.number(), startMs: v.number(), endMs: v.number(), text: v.string(), speaker: v.optional(v.string()) })),
    /** The voices heard in this piece: who each is, when a remembered voice (or the owner's own) matched. */
    speakers: v.optional(v.record(v.string(), v.object({ name: v.optional(v.string()), you: v.optional(v.boolean()), recognised: v.optional(v.boolean()) }))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const meeting = await ctx.db.get(args.id);
    if (!meeting?.phone) return null;
    let added = 0;
    const heard: Record<string, { source?: "you" | "them"; name?: string; recognised?: boolean }> = {};
    for (const [id, who] of Object.entries(args.speakers ?? {})) heard[id] = { source: who.you ? "you" : "them", ...(who.name ? { name: who.name, recognised: who.recognised } : {}) };
    for (const { speaker, ...segment } of args.segments) {
      const text = segment.text.trim().slice(0, 4000);
      if (!text) continue;
      const existing = await ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", args.id).eq("seq", segment.seq)).first();
      if (existing) continue;
      // A phone hears one microphone. With voices told apart, a line is the owner's only if its voice matched theirs.
      const mine = speaker ? heard[speaker]?.source === "you" || meeting.speakers?.[speaker]?.source === "you" : true;
      await ctx.db.insert("meetingSegments", { ...segment, text, source: mine ? "you" : "them", ...(speaker ? { speaker } : {}), meetingId: args.id });
      if (speaker) heard[speaker] = { source: mine ? "you" : "them", ...heard[speaker] };
      added += 1;
    }
    const speakers = Object.keys(heard).length ? withSpeakers(meeting.speakers, heard) : meeting.speakers;
    const phone = { ...meeting.phone, pending: Math.max(0, meeting.phone.pending - 1) };
    const dropped = (meeting.droppedMs ?? 0) + (args.droppedMs ?? 0);
    await ctx.db.patch(args.id, { phone, segments: meeting.segments + added, aliveAt: Date.now(), ...(speakers ? { speakers } : {}), ...(dropped ? { droppedMs: dropped } : {}) });
    if (phone.finishing && phone.pending === 0 && meeting.status === "listening") await closeOut(ctx, { ...meeting, segments: meeting.segments + added });
    return null;
  },
});

/** The owner stopped: closed once every piece sent is written down. */
export const finishPhone = mutation({
  args: { key: vKey, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting?.phone || meeting.status !== "listening") return null;
    if (meeting.phone.pending > 0) await ctx.db.patch(args.id, { phone: { ...meeting.phone, finishing: true }, aliveAt: Date.now() });
    else await closeOut(ctx, meeting);
    return null;
  },
});

/** Cancelled before anything was kept: nothing is left behind. */
export const abandonPhone = mutation({
  args: { key: vKey, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (meeting?.phone && meeting.status === "listening" && meeting.segments === 0 && meeting.phone.pending === 0) await removeMeeting(ctx, args.id);
    return null;
  },
});

/** What a piece needs to be written down: the speech settings, while the meeting is still taking pieces. */
export const phoneContext = internalQuery({
  args: { id: v.id("meetings") },
  handler: async (ctx, args) => {
    const meeting = await ctx.db.get(args.id);
    if (!meeting?.phone) return null;
    return {
      speech: meeting.speech ?? { provider: "local" as const, model: "small" as const, language: "en", vocabulary: "" },
      // Whether Perry may know the voices it was told the names of, and the owner's own, in this recording.
      memory: (await ctx.db.query("installation").first())?.meetingVoiceMemory !== false,
    };
  },
});

/** A promise stays open until the owner ticks off or removes its linked to-do. */
async function promiseOpen(ctx: QueryCtx, todoId?: Id<"todos">): Promise<boolean> {
  if (!todoId) return true;
  const todo = await ctx.db.get(todoId);
  return todo !== null && todo.doneAt === undefined;
}

/** What the pet's page watches: small, because he stays mounted for days. No transcripts. */
export const pet = query({
  args: { key: vKey, device: vDevice },
  handler: async (ctx, args): Promise<PetMeetings> => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const install = await ctx.db.query("installation").first();
    const [nearest] = await runningPets(ctx, now);
    const askedRows = nearest?.device === args.device ? await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "asked").gt("startedAt", now - ASK_WAIT_MS)).collect() : [];
    const asked = askedRows.find((row) => row.device === args.device);
    const listening = (await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).collect()).find((row) => row.device === args.device && !row.phone);
    const rows = await ctx.db.query("upcomingMeetings").collect();
    const [written] = (await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "done").gt("startedAt", now - 12 * 60 * 60_000)).collect())
      .filter((row) => row.device === args.device && !row.phone && row.writtenAt !== undefined && now - row.writtenAt < ANNOUNCE_MS)
      .sort((a, b) => b.writtenAt! - a.writtenAt!);
    // An untracked promise is still open. A rewrite can retain a to-do that is already done.
    let clear = true;
    for (const action of written?.actions ?? []) {
      if (await promiseOpen(ctx, action.todoId)) { clear = false; break; }
    }
    return {
      ...(asked ? { asked: { id: asked._id, title: asked.title } } : {}),
      ...(written ? { written: { id: written._id, title: written.title, at: written.writtenAt!, clear } } : {}),
      ...(listening ? { listening: { id: listening._id, title: listening.title, stopAsked: listening.stopAsked === true } } : {}),
      upcoming: rows.filter((row) => !row.dismissedAt && row.endsAt > now).sort((a, b) => a.startsAt - b.startsAt).slice(0, 5)
        .map((row) => ({ eventId: row.eventId, title: row.title, startsAt: row.startsAt, endsAt: row.endsAt, ...(row.joinUrl ? { joinUrl: row.joinUrl } : {}), ...(row.attendees ? { attendees: row.attendees.slice(0, 5) } : {}) })),
      headsUp: install?.meetingHeadsUp !== false,
      notice: install?.meetingNotice !== false,
      language: install?.meetingSpeech?.language ?? "en",
    };
  },
});

/**
 * "Started by mistake?" then Discard, from the pet that recorded it: only its own meeting, only just ended.
 * Anything the owner typed during it stays, as a page in Brain.
 */
export const discard = mutation({
  args: { key: vKey, device: vDevice, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.device !== args.device || meeting.phone || !meeting.endedAt || Date.now() - meeting.endedAt > DISCARD_MS) return null;
    if (meeting.status === "asked" || meeting.status === "listening") return null;
    const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    await removeMeeting(ctx, args.id, Boolean(note?.content.trim()));
    return null;
  },
});

/** "Not now" on the heads-up. */
export const dismissUpcoming = mutation({
  args: { key: vKey, eventId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.query("upcomingMeetings").withIndex("by_event", (q) => q.eq("eventId", args.eventId)).first();
    if (row) await ctx.db.patch(row._id, { dismissedAt: Date.now() });
    return null;
  },
});

// --- The dashboard ---------------------------------------------------------------------------------

export const list = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<Array<MeetingSummary & { stopAsked?: true }>> => {
    assertDashboardKey(args.key);
    const rows = await ctx.db.query("meetings").withIndex("by_started").order("desc").take(200);
    return await Promise.all(rows.filter((row) => row.status !== "asked" || row.startedAt > Date.now() - ASK_WAIT_MS).map(async (row) => {
      const note = row.noteId ? await ctx.db.get(row.noteId) : null;
      // The words, not the headings ("Summary", "Next steps") that every write-up starts with.
      const preview = note?.content.replace(/^#{1,6} .*$/gm, " ").replace(/[#*_`>-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
      // The live card's Stop says so once it was pressed anywhere.
      return { ...summaryOf(row), ...(preview ? { preview } : {}), ...(row.stopAsked ? { stopAsked: true as const } : {}) };
    }));
  },
});

export const get = query({
  args: { key: vKey, id: v.string() },
  handler: async (ctx, args): Promise<MeetingView | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("meetings", args.id);
    const meeting = id ? await ctx.db.get(id) : null;
    if (!meeting) return null;
    const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    const { summary, thoughts } = sectionsOf(meeting, note?.content ?? "");
    const followUp = meeting.followUp;
    return {
      ...summaryOf(meeting),
      summary,
      thoughts,
      ...(!note ? { noteId: undefined } : {}),
      ...(meeting.joinUrl ? { joinUrl: meeting.joinUrl } : {}),
      ...(meeting.attendees ? { attendees: meeting.attendees } : {}),
      ...(meeting.heard ? { heard: meeting.heard } : {}),
      ...(meeting.droppedMs ? { droppedMs: meeting.droppedMs } : {}),
      template: templateOf(meeting.template, await customTemplates(ctx)),
      stopAsked: meeting.stopAsked === true,
      actions: (meeting.actions ?? []).map((action) => ({ text: action.text, ...(action.owner ? { owner: action.owner } : {}), ...(action.quote ? { quote: action.quote } : {}), ...(action.at !== undefined ? { at: action.at } : {}), added: Boolean(action.todoId) })),
      ...(followUp ? { followUp: { state: followUp.state, at: followUp.at, ...(followUp.subject !== undefined ? { subject: followUp.subject } : {}), ...(followUp.body !== undefined ? { body: followUp.body } : {}), ...(followUp.error ? { error: followUp.error } : {}) } } : {}),
      editedSince: Boolean(note && meeting.writtenRevision !== undefined && note.revision !== meeting.writtenRevision),
      ...(meeting.status === "writing" && meeting.endedAt ? { writingSince: meeting.endedAt } : {}),
    };
  },
});

/** What was said, in order. */
export const transcript = query({
  args: { key: vKey, id: v.string() },
  handler: async (ctx, args): Promise<MeetingSegment[]> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("meetings", args.id);
    if (!id) return [];
    const meeting = await ctx.db.get(id);
    const rows = (await segmentsOf(ctx, id)).sort((a, b) => a.startMs - b.startMs || a.seq - b.seq);
    const named = nameSegments(rows, meeting?.speakers, meeting?.attendees);
    return rows.map(({ seq, source, startMs, endMs, text, speaker }, index) => ({ seq, source, startMs, endMs, text, ...(speaker ? { speaker } : {}), name: named[index].name }));
  },
});

/**
 * The last lines of a call, for the pet's live notes page: bounded, because the pet stays mounted for days and
 * hears every new line, so it never reads a long call whole (the dashboard's `transcript` does that).
 */
export const latestLines = query({
  args: { key: vKey, id: v.id("meetings"), limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<Array<{ seq: number; name: string; mine: boolean; text: string }>> => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting) return [];
    const limit = Math.min(60, Math.max(1, Math.floor(args.limit ?? 30)));
    // A silent chunk is saved as an empty line: read a few more than asked for, and leave those out.
    const rows = (await ctx.db.query("meetingSegments").withIndex("by_meeting", (q) => q.eq("meetingId", args.id)).order("desc").take(limit + 20)).filter((row) => row.text.trim()).slice(0, limit).sort((a, b) => a.startMs - b.startMs || a.seq - b.seq);
    return nameSegments(rows, meeting.speakers, meeting.attendees, "Them").map(({ seq, source, text, name }) => ({ seq, name, mine: source === "you", text: text.slice(0, 600) }));
  },
});

/** Who spoke, for the transcript's rename menu: each voice with a line it said, and the calendar's invitees to pick from. */
export const speakers = query({
  args: { key: vKey, id: v.string() },
  handler: async (ctx, args): Promise<SpeakersView> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("meetings", args.id);
    const meeting = id ? await ctx.db.get(id) : null;
    if (!meeting) return { speakers: [], attendees: [], written: false };
    const rows = (await segmentsOf(ctx, meeting._id)).sort((a, b) => a.startMs - b.startMs || a.seq - b.seq);
    const seen = new Map<string, { lines: number; sample: string }>();
    for (const row of rows) {
      if (!row.speaker || !meeting.speakers?.[row.speaker]) continue;
      const each = seen.get(row.speaker) ?? { lines: 0, sample: row.text.slice(0, 90) };
      each.lines += 1;
      seen.set(row.speaker, each);
    }
    const attendees = meeting.attendees ?? [];
    return {
      attendees,
      written: meeting.writtenRevision !== undefined,
      speakers: [...seen.entries()].sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1))).map(([speaker, found]) => {
        const info = meeting.speakers![speaker];
        const who = speakerName(speaker, meeting.speakers, attendees);
        return { id: speaker, label: who.label, named: who.named, calendar: who.named && !info.name && info.source !== "you", source: info.source, recognised: info.recognised === true && Boolean(info.name), ...(info.suggested && !info.name ? { suggested: info.suggested } : {}), ...found };
      }),
    };
  },
});

async function speakersOf(ctx: MutationCtx, id: Id<"meetings">, speaker: string): Promise<{ meeting: Doc<"meetings">; speakers: Speakers }> {
  const meeting = await mine(ctx, id);
  if (!meeting.speakers?.[speaker]) throw new Error("This speaker is not in the meeting.");
  return { meeting, speakers: { ...meeting.speakers } };
}

const voiceMemoryOn = async (ctx: { db: QueryCtx["db"] }) => (await ctx.db.query("installation").first())?.meetingVoiceMemory !== false;

/**
 * Name a speaker, once, and every line of theirs says it. Nothing is written again: the notes keep what they said
 * until the owner asks for "Rewrite notes with names". A blank name puts the speaker back to "Speaker N". A name given
 * is remembered with the voice on this computer, if the owner allows that (convex/speakers.ts).
 */
export const nameSpeaker = mutation({
  args: { key: vKey, id: v.id("meetings"), speaker: v.string(), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const { speakers } = await speakersOf(ctx, args.id, args.speaker);
    const name = args.name.trim().slice(0, 60);
    const { name: previous, recognised: _recognised, suggested: _suggested, rejected: _rejected, ...rest } = speakers[args.speaker];
    speakers[args.speaker] = { ...rest, ...(name ? { name } : {}), source: name ? "them" : rest.source };
    await ctx.db.patch(args.id, { speakers });
    await indexMeeting(ctx, args.id);
    if (name && await voiceMemoryOn(ctx)) await ctx.scheduler.runAfter(0, internal.speakers.remember, { id: args.id, speaker: args.speaker, name, ...(previous ? { previous } : {}) });
    return null;
  },
});

/** "That's me": this voice is the owner's, which also teaches Perry the owner's voice for phone recordings. */
export const claimSpeaker = mutation({
  args: { key: vKey, id: v.id("meetings"), speaker: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const { speakers } = await speakersOf(ctx, args.id, args.speaker);
    speakers[args.speaker] = { source: "you" };
    await ctx.db.patch(args.id, { speakers });
    await indexMeeting(ctx, args.id);
    if (await voiceMemoryOn(ctx)) await ctx.scheduler.runAfter(0, internal.speakers.remember, { id: args.id, speaker: args.speaker });
    return null;
  },
});

/** "Not them" on a name Perry gave from a remembered voice: it goes, and is not given to this voice again in this meeting. */
export const notThem = mutation({
  args: { key: vKey, id: v.id("meetings"), speaker: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const { speakers } = await speakersOf(ctx, args.id, args.speaker);
    const { name: _name, recognised: _recognised, ...rest } = speakers[args.speaker];
    speakers[args.speaker] = { ...rest, rejected: true };
    await ctx.db.patch(args.id, { speakers });
    await indexMeeting(ctx, args.id);
    return null;
  },
});

/** "Not a name": a suggestion the owner does not want is dropped. */
export const dismissSuggestion = mutation({
  args: { key: vKey, id: v.id("meetings"), speaker: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const { speakers } = await speakersOf(ctx, args.id, args.speaker);
    const { suggested, ...rest } = speakers[args.speaker];
    speakers[args.speaker] = { ...rest, ...(suggested ? { dismissed: suggested } : {}) };
    await ctx.db.patch(args.id, { speakers });
    return null;
  },
});

export type MeetingHit = {
  id: Id<"meetings">; title: string; startedAt: number; status: Doc<"meetings">["status"];
  titleMatch: boolean;
  /** Where its written notes matched. */
  note?: string;
  /** Where what was said matched, earliest first: when, who, and the words around the match. */
  said: Array<{ startMs: number; source: "you" | "them"; snippet: string }>;
  /** More matches in what was said than are listed. */
  moreSaid: number;
};
export type MeetingSearch = { results: MeetingHit[]; more: boolean };

/** Meetings read for a search, newest first, and what is read of each one's words and notes. */
const SEARCHED_MEETINGS = 500;
const SAID_PER_MEETING = 3;

/**
 * Search every meeting: by title, by what Perry wrote and the owner typed, and by what was said, which has its own
 * full-text index. `limit` grows for "Show more", so each reading is a bounded one; a meeting deleted takes its
 * words with it (removeMeeting), and one the owner deleted with Undo still pending is hidden by the page.
 */
export const search = query({
  args: { key: vKey, q: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<MeetingSearch> => {
    assertDashboardKey(args.key);
    return searchMeetings(ctx, args.q, args.limit);
  },
});

/** The search itself, also what the one search for everything reads (search.ts). */
export async function searchMeetings(ctx: QueryCtx, q: string, limitAsked?: number): Promise<MeetingSearch> {
  const text = q.trim().slice(0, 200);
  const limit = Math.min(100, Math.max(1, Math.floor(limitAsked ?? 20)));
  if (text.length < 2) return { results: [], more: false };
  const needle = text.toLocaleLowerCase();
  const recent = (await ctx.db.query("meetings").withIndex("by_started").order("desc").take(SEARCHED_MEETINGS)).filter((row) => row.status !== "asked");
  const byId = new Map<string, Doc<"meetings">>(recent.map((row) => [row._id, row]));
  const byNote = new Map<string, Doc<"meetings">>(recent.flatMap((row) => (row.noteId ? [[row.noteId, row] as const] : [])));
  const found = new Map<string, MeetingHit & { score: number }>();
  const hit = (row: Doc<"meetings">) => {
    let entry = found.get(row._id);
    if (!entry) {
      entry = { id: row._id, title: row.title, startedAt: row.startedAt, status: row.status, titleMatch: false, said: [], moreSaid: 0, score: 0 };
      found.set(row._id, entry);
    }
    return entry;
  };
  for (const row of recent) {
    if (row.title.toLocaleLowerCase().includes(needle)) { const entry = hit(row); entry.titleMatch = true; entry.score += 1000; }
  }
  for (const note of await ctx.db.query("notes").withSearchIndex("search_text", (q) => q.search("search", text)).take(200)) {
    const row = byNote.get(note._id);
    if (!row) continue;
    const entry = hit(row);
    // The words, not the headings, quote marks and bullets around them.
    entry.note = snippetAround(note.content.replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, ""), text, 160);
    entry.score += 5;
  }
  for (const segment of await ctx.db.query("meetingSegments").withSearchIndex("search_text", (q) => q.search("text", text)).take(400)) {
    const row = byId.get(segment.meetingId) ?? await ctx.db.get(segment.meetingId);
    if (!row || row.status === "asked") continue;
    const entry = hit(row);
    entry.score += 1;
    if (entry.said.length < SAID_PER_MEETING) entry.said.push({ startMs: segment.startMs, source: segment.source, snippet: snippetAround(segment.text, text) });
    else entry.moreSaid += 1;
  }
  const ordered = [...found.values()].sort((a, b) => b.score - a.score || b.startedAt - a.startedAt);
  return {
    results: ordered.slice(0, limit).map(({ score: _score, said, ...entry }) => ({ ...entry, said: said.sort((a, b) => a.startMs - b.startMs) })),
    more: ordered.length > limit,
  };
}

/** The chat about this meeting, if it has been started: one for each meeting (its request id says so), made by the first question. */
export const chat = query({
  args: { key: vKey, id: v.string() },
  handler: async (ctx, args): Promise<Id<"conversations"> | null> => {
    assertDashboardKey(args.key);
    const chat = await ctx.db.query("conversations").withIndex("by_create_request", (q) => q.eq("createRequestId", chatRequestId(args.id))).first();
    return chat?._id ?? null;
  },
});

/** The dashboard's Listen: the pet the owner touched last takes it, as with a look at the screen (screen.ts). */
export const ask = mutation({
  args: { key: vKey, title: v.optional(v.string()), eventId: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ id: Id<"meetings"> } | { error: string }> => {
    assertDashboardKey(args.key);
    const active = await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).first();
    if (active) return { id: active._id };
    const waiting = await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "asked").gt("startedAt", Date.now() - ASK_WAIT_MS)).first();
    if (waiting) return { id: waiting._id };
    const [pet] = await runningPets(ctx);
    if (!pet) return { error: "Open the Perry desktop app on the computer you take calls on. It does the listening, with or without the pet on screen." };
    const now = Date.now();
    const event = args.eventId ? await ctx.db.query("upcomingMeetings").withIndex("by_event", (q) => q.eq("eventId", args.eventId!)).first() : null;
    if (args.eventId && (!event || event.endsAt <= now)) return { error: "This calendar meeting has ended or is no longer available. Refresh your calendar." };
    const title = (args.title ?? event?.title)?.trim().slice(0, 160) || await defaultTitle(ctx, now);
    const id = await ctx.db.insert("meetings", { title, status: "asked", device: pet.device, startedAt: now, aliveAt: now, segments: 0, ...(args.title?.trim() || event ? { named: true } : {}), ...(event ? { eventId: event.eventId, attendees: event.attendees, attendeeEmails: event.attendeeEmails, joinUrl: event.joinUrl } : {}) });
    return { id };
  },
});

export const stop = mutation({
  args: { key: vKey, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await mine(ctx, args.id);
    if (meeting.status === "listening") await ctx.db.patch(args.id, { stopAsked: true });
    return null;
  },
});

/** The notes template, chosen before the call ends: the first write-up uses it. */
export const setTemplate = mutation({
  args: { key: vKey, id: v.id("meetings"), template: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await mine(ctx, args.id);
    if (meeting.status !== "asked" && meeting.status !== "listening") return null;
    await ctx.db.patch(args.id, { template: templateOf(args.template, await customTemplates(ctx)) });
    return null;
  },
});

/** Most lines of notes whose times are kept, and the longest one that is. */
const MOST_MARKS = 400;
const MARK_CHARS = 300;

/**
 * When the owner wrote each line of their notes: the page sends its lines with how long ago each was written (its own
 * clock may differ from this one's), and each is kept as a time into the call. The page's words are not changed.
 * Taken until the first write-up has the notes; after that they are as they were then.
 */
export const setTyped = mutation({
  // A line without `ago` was there before this page opened: it keeps the time it already has, if any.
  args: { key: vKey, id: v.id("meetings"), lines: v.array(v.object({ text: v.string(), ago: v.optional(v.number()) })) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.typed !== undefined || meeting.status === "done" || meeting.status === "failed") return null;
    await ctx.db.patch(args.id, { typedMarks: markedLines(meeting, args.lines) });
    return null;
  },
});

/** The lines of notes with the time each was written, as kept on the meeting (see setTyped). */
function markedLines(meeting: Doc<"meetings">, lines: Array<{ text: string; ago?: number }>): TypedMark[] {
  const now = Date.now();
  const last = (meeting.endedAt ?? now) - meeting.startedAt;
  const before = [...(meeting.typedMarks ?? [])];
  return lines.slice(-MOST_MARKS).flatMap((line) => {
    const text = line.text.trim().slice(0, MARK_CHARS);
    if (!text) return [];
    if (line.ago === undefined || !Number.isFinite(line.ago)) {
      const known = before.findIndex((mark) => mark.text === text);
      return known < 0 ? [] : [before.splice(known, 1)[0]];
    }
    return [{ text, at: Math.round(Math.min(last, Math.max(0, now - Math.max(0, line.ago) - meeting.startedAt))) }];
  });
}

/**
 * The notes written on the phone while it records (the phone has no note editor of its own): the words go onto the
 * meeting's page as the dashboard's editor saves them, and each line's time is kept as setTyped does, in one write.
 * Taken until the first write-up has the notes. `from` is the words the phone last wrote there ("" at first): a page that
 * has changed since (typed in the dashboard meanwhile) is not overwritten, and false comes back.
 */
export const setPhoneNotes = mutation({
  args: { key: vKey, id: v.id("meetings"), from: v.string(), content: v.string(), lines: v.array(v.object({ text: v.string(), ago: v.optional(v.number()) })) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.typed !== undefined || meeting.status === "done" || meeting.status === "failed") return true;
    const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    if (note && note.content !== args.from && note.content !== args.content) return false;
    if (note) await writePage(ctx, note, { content: args.content }, { by: "owner" });
    await ctx.db.patch(args.id, { typedMarks: markedLines(meeting, args.lines) });
    return true;
  },
});

/** Write it up again, with this template if given; also how a failed one is tried again. */
export const regenerate = mutation({
  args: { key: vKey, id: v.id("meetings"), template: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await mine(ctx, args.id);
    if (meeting.status === "listening" || meeting.status === "asked") throw new Error("It's still listening to this call.");
    if (meeting.status === "writing") throw new Error("Perry is already writing this up.");
    await ctx.db.patch(args.id, { status: "writing", attempts: 0, claim: undefined, claimedAt: undefined, error: undefined, endedAt: meeting.endedAt ?? Date.now(), ...(args.template ? { template: templateOf(args.template, await customTemplates(ctx)) } : {}) });
    return null;
  },
});

export const rename = mutation({
  args: { key: vKey, id: v.id("meetings"), title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await mine(ctx, args.id);
    const title = args.title.trim().slice(0, 160);
    if (!title) return null;
    await ctx.db.patch(args.id, { title, named: true });
    const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    if (note) await writePage(ctx, note, { title }, { by: "owner" });
    return null;
  },
});

/** One promise made in a meeting: who, the words it stands on, and the to-do it became, if it did. */
export type Commitment = {
  meeting: Id<"meetings">; title: string; startedAt: number; index: number;
  text: string; owner?: string; quote?: string; at?: number;
  todo?: { id: Id<"todos">; done: boolean };
  /** It was made a to-do; `todo` is missing when the owner has since deleted that to-do. */
  added?: true;
};
const COMMITMENT_MEETINGS = 300;

/**
 * Every action item taken on in the owner's meetings, newest meeting first, in one list: the Commitments view. An item has
 * what its write-up gave it (an owner only when the call named one, the words it came from, the moment), never more: a
 * due date is not made up, and an owner is not guessed. One with a to-do is done when that to-do is ticked. When such a
 * to-do's time has passed and it is still open, the owner is told once (followUps.ts, `sweep`).
 */
export const commitments = query({
  args: { key: vKey, limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ items: Commitment[]; more: boolean }> => {
    assertDashboardKey(args.key);
    const limit = Math.min(200, Math.max(1, Math.floor(args.limit ?? 50)));
    const items: Commitment[] = [];
    let more = false;
    // Read newest first and stop at the page: a long history is never loaded whole.
    let read = 0;
    outer: for await (const meeting of ctx.db.query("meetings").withIndex("by_started").order("desc")) {
      if (++read > COMMITMENT_MEETINGS) break;
      if (meeting.status !== "done") continue;
      for (const [index, action] of (meeting.actions ?? []).entries()) {
        if (items.length >= limit) { more = true; break outer; }
        const todo = action.todoId ? await ctx.db.get(action.todoId) : null;
        items.push({
          meeting: meeting._id, title: meeting.title, startedAt: meeting.startedAt, index, text: action.text,
          ...(action.owner ? { owner: action.owner } : {}), ...(action.quote ? { quote: action.quote } : {}), ...(action.at !== undefined ? { at: action.at } : {}),
          ...(todo ? { todo: { id: todo._id, done: todo.doneAt !== undefined } } : {}),
          ...(action.todoId ? { added: true as const } : {}),
        });
      }
    }
    return { items, more };
  },
});

/** An action item from the write-up, onto the owner's to-do list: the owner's own ("You") go by themselves, as finishNotes writes them up; this is for the rest. */
export const addAction = mutation({
  args: { key: vKey, id: v.id("meetings"), index: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await mine(ctx, args.id);
    const actions = [...(meeting.actions ?? [])];
    const action = actions[args.index];
    if (!action || action.todoId) return null;
    actions[args.index] = { ...action, todoId: await insertTodo(ctx, { title: action.text.slice(0, 200), by: "owner" }) };
    await ctx.db.patch(args.id, { actions });
    return null;
  },
});

async function removeMeeting(ctx: MutationCtx, id: Id<"meetings">, keepNote = false) {
  const meeting = await ctx.db.get(id);
  if (!meeting) return;
  await indexMeeting(ctx, id, true);
  for (const segment of await segmentsOf(ctx, id)) await ctx.db.delete(segment._id);
  if (meeting.noteId && !keepNote) await removePage(ctx, meeting.noteId);
  await ctx.db.delete(id);
  // Its speakers' voiceprints, kept on this computer for naming them, go with it.
  if (meeting.speakers) await ctx.scheduler.runAfter(0, internal.speakers.dropMeeting, { id });
}

/** Delete a meeting, what was said in it and its page. A pet still listening hears it is gone and stops. */
export const remove = mutation({
  args: { key: vKey, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await removeMeeting(ctx, args.id);
    return null;
  },
});

/** Every template to choose from: the built-in ones, then the owner's. */
export const templates = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<TemplateChoice[]> => {
    assertDashboardKey(args.key);
    return templateChoices(await customTemplates(ctx));
  },
});

/** A new template of the owner's, or `id`'s changed. A meeting written up with one keeps its notes if the template changes later. */
export const saveTemplate = mutation({
  args: { key: vKey, id: v.optional(v.string()), label: v.string(), guidance: v.string() },
  returns: v.string(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    const own = install.meetingTemplates ?? [];
    const index = args.id ? own.findIndex((item) => item.id === args.id) : -1;
    if (args.id && index < 0) throw new Error("This template was deleted.");
    if (index < 0 && own.length >= TEMPLATES_MAX) throw new Error(`Keep to ${TEMPLATES_MAX} templates of your own; delete one first.`);
    const { label, guidance } = checkTemplate(args, own.filter((_, at) => at !== index));
    const id = index >= 0 ? own[index].id : `custom-${crypto.randomUUID().slice(0, 8)}`;
    const next = index >= 0 ? own.map((item, at) => (at === index ? { id, label, guidance } : item)) : [...own, { id, label, guidance }];
    await ctx.db.patch(install._id, { meetingTemplates: next });
    return id;
  },
});

/** One of the owner's templates goes; the built-in ones cannot. A meeting that had chosen it is written up as General. */
export const removeTemplate = mutation({
  args: { key: vKey, id: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (install?.meetingTemplates?.some((item) => item.id === args.id)) await ctx.db.patch(install._id, { meetingTemplates: install.meetingTemplates.filter((item) => item.id !== args.id) });
    return null;
  },
});

export const settings = query({
  args: { key: vKey },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    return { headsUp: install?.meetingHeadsUp !== false, notice: install?.meetingNotice !== false, speech: install?.meetingSpeech ?? { provider: "local" as const, model: "small" as const, language: "en", vocabulary: "" }, engine: install?.meetingEngine ?? null, voiceMemory: install?.meetingVoiceMemory !== false };
  },
});

export const setSettings = mutation({
  args: { key: vKey, headsUp: v.optional(v.boolean()), notice: v.optional(v.boolean()), speech: v.optional(v.object({ provider: v.union(v.literal("local"), v.literal("groq")), model: v.union(v.literal("small"), v.literal("large-v3-turbo")), language: v.string(), vocabulary: v.string() })), engine: v.optional(v.union(vEngine, v.null())), voiceMemory: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    if (args.speech && (!/^(auto|[a-z]{2})$/.test(args.speech.language) || args.speech.vocabulary.length > 800)) throw new Error("Choose a speech language and keep vocabulary under 800 characters.");
    if (args.speech?.provider === "local" && args.speech.language === "auto") throw new Error("Choose a language for the local speech model.");
    await ctx.db.patch(install._id, { ...(args.headsUp === undefined ? {} : { meetingHeadsUp: args.headsUp }), ...(args.notice === undefined ? {} : { meetingNotice: args.notice }), ...(args.speech ? { meetingSpeech: args.speech } : {}), ...(args.engine === undefined ? {} : { meetingEngine: args.engine ?? undefined }), ...(args.voiceMemory === undefined ? {} : { meetingVoiceMemory: args.voiceMemory }) });
    return null;
  },
});

// --- The runner's write-up -------------------------------------------------------------------------

/** Meetings waiting for a write-up. Only ids: the words come with the claim, so a long transcript is not sent each time this is read. */
export const pendingNotes = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Array<{ id: Id<"meetings">; engine?: EngineKind }>> => {
    await authenticate(ctx, args.token);
    // Writing up takes a model call: paused, none is made (pause.ts).
    if (await pausedAt(ctx)) return [];
    const now = Date.now();
    const rows = await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "writing")).collect();
    // The engine Settings → Meetings names, tried first (runner/index.ts writeMeetings).
    const engine = (await ctx.db.query("installation").first())?.meetingEngine;
    return rows.filter((row) => (row.claimedAt ?? 0) < now - CLAIM_MS).slice(0, 5).map((row) => ({ id: row._id, ...(engine ? { engine } : {}) }));
  },
});

/** Take one, with all it needs. Null when it is gone or taken. */
export const claimNotes = mutation({
  args: { token: v.string(), id: v.id("meetings") },
  handler: async (ctx, args): Promise<{ claim: string; title: string; named: boolean; transcript: string; typed: string; marks: TypedMark[]; template: MeetingTemplate; guidance: string; attendees: string[] } | null> => {
    await authenticate(ctx, args.token);
    if (await pausedAt(ctx)) return null;
    const meeting = await ctx.db.get(args.id);
    const now = Date.now();
    if (meeting?.status !== "writing" || (meeting.claimedAt ?? 0) >= now - CLAIM_MS) return null;
    const claim = crypto.randomUUID();
    await ctx.db.patch(args.id, { claimedAt: now, claim });
    const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    const custom = await customTemplates(ctx);
    return {
      claim,
      title: meeting.title,
      named: meeting.named === true,
      transcript: transcriptText(nameSegments(await segmentsOf(ctx, args.id), meeting.speakers, meeting.attendees, "Them")),
      typed: meeting.typed ?? note?.content ?? "",
      marks: meeting.typedMarks ?? [],
      template: templateOf(meeting.template, custom),
      guidance: guidanceOf(meeting.template, custom),
      attendees: meeting.attendees ?? [],
    };
  },
});

export const renewNotes = mutation({
  args: { token: v.string(), id: v.id("meetings"), claim: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await authenticate(ctx, args.token);
    const meeting = await ctx.db.get(args.id);
    if (meeting?.status === "writing" && meeting.claim === args.claim) await ctx.db.patch(args.id, { claimedAt: Date.now() });
    return null;
  },
});

export const retryNotes = internalMutation({
  args: { id: v.id("meetings"), claim: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const meeting = await ctx.db.get(args.id);
    if (meeting?.status === "writing" && meeting.claim === args.claim) await ctx.db.patch(args.id, { claim: undefined, claimedAt: undefined });
    return null;
  },
});

/** The most next steps one write-up puts on the to-do list by itself. */
const MOST_AUTO_TODOS = 5;

/**
 * The write-up, or why not. It goes on the owner's page, above what they typed,
 * which is kept word for word; what they typed while it was being written is
 * kept too. Marked as from outside, because a call's words are in it.
 */
export const finishNotes = mutation({
  args: {
    token: v.string(), id: v.id("meetings"), claim: v.string(), title: v.optional(v.string()), markdown: v.optional(v.string()),
    actions: v.optional(v.array(v.object({ text: v.string(), owner: v.optional(v.string()), quote: v.optional(v.string()), at: v.optional(v.number()) }))), error: v.optional(v.string()),
    /** What was said around some of the owner's lines (lib/meetings.ts enhancedNotes): set under them, in the page's "Your notes". */
    expansions: v.optional(v.array(v.object({ line: v.number(), detail: v.string(), text: v.optional(v.string()) }))),
    /** Names the call itself used for a voice ("Thanks, Priya"), kept for the owner to confirm; never applied. */
    suggestions: v.optional(v.array(v.object({ speaker: v.string(), name: v.string() }))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await authenticate(ctx, args.token);
    const meeting = await ctx.db.get(args.id);
    if (!meeting || meeting.status !== "writing" || meeting.claim !== args.claim) return null;
    if (!args.markdown?.trim()) {
      const attempts = (meeting.attempts ?? 0) + 1;
      const failed = attempts >= MOST_ATTEMPTS;
      await ctx.db.patch(args.id, { attempts, claimedAt: Date.now(), ...(failed ? { status: "failed" as const, claim: undefined, error: `Perry couldn't write this up: ${(args.error ?? "no answer").slice(0, 300)}. The transcript is safe; try again.` } : {}) });
      if (!failed) await ctx.scheduler.runAfter(5_000, internal.meetings.retryNotes, { id: args.id, claim: args.claim });
      return null;
    }
    const clean = await scrubbed(ctx, args.markdown);
    const title = !meeting.named && args.title?.trim() ? args.title.trim().slice(0, 160) : meeting.title;
    let note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    if (!note) {
      // Its page was deleted from Brain: the write-up makes a new one.
      const noteId = await insertPage(ctx, { title, content: "", author: { by: "assistant", outside: true } });
      await ctx.db.patch(args.id, { noteId });
      note = await ctx.db.get(noteId);
    }
    const typed = meeting.typed ?? note!.content;
    // Their words are theirs: only the lines Perry added under (what was said on the call, so scrubbed like the rest) are new.
    const expansions: Array<{ line: number; detail: string; text?: string }> = [];
    for (const expansion of (args.expansions ?? []).slice(0, 100)) {
      const detail = (await scrubbed(ctx, expansion.detail.slice(0, 600))).text.trim();
      if (detail) expansions.push({ line: expansion.line, detail, ...(expansion.text ? { text: expansion.text.slice(0, 2000) } : {}) });
    }
    await writePage(ctx, note!, { title, content: writtenUp(clean.text, typed, expansions) }, { by: "assistant", outside: true });
    const revision = (await ctx.db.get(note!._id))!.revision;
    // A name said to a voice by the call: offered for one tap, to an unnamed voice only.
    const speakers = { ...meeting.speakers };
    for (const { speaker, name } of (args.suggestions ?? []).slice(0, 12)) {
      const clean = name.trim().replace(/\s+/g, " ").slice(0, 60);
      const info = speakers[speaker];
      if (info && !info.name && info.source !== "you" && clean && info.dismissed?.toLowerCase() !== clean.toLowerCase() && !/^(you|them|others?|speaker \d+)$/i.test(clean) && !onlyAttendee(speakers, meeting.attendees)) speakers[speaker] = { ...info, suggested: clean };
    }
    // What was said in the call is outside text: a quote is kept as the page's lines are, with secrets left out.
    const actions: NonNullable<Doc<"meetings">["actions"]> = [];
    // The runner knows the start of a run of talk; the quote's own phrase is placed to the second here.
    const phrases = (args.actions ?? []).some((action) => action.quote?.trim()) ? (await segmentsOf(ctx, args.id)).sort((a, b) => a.startMs - b.startMs).map((segment) => ({ startMs: segment.startMs, words: wordsOf(segment.text) })) : [];
    for (const action of (args.actions ?? []).slice(0, 50)) {
      const text = action.text.slice(0, 300);
      const quote = action.quote?.trim() ? (await scrubbed(ctx, action.quote.trim().slice(0, 300))).text : "";
      const todoId = meeting.actions?.find((old) => old.text === text)?.todoId;
      const needle = quote ? wordsOf(action.quote!) : "";
      const exact = needle.length >= 8 ? phrases.find((phrase) => phrase.words.includes(needle))?.startMs : undefined;
      actions.push({
        text,
        ...(action.owner?.trim() ? { owner: action.owner.trim().slice(0, 80) } : {}),
        ...(quote ? { quote } : {}),
        ...(exact !== undefined ? { at: exact } : action.at !== undefined && Number.isFinite(action.at) && action.at >= 0 ? { at: Math.floor(action.at) } : {}),
        // A new write-up's actions are new, but what is already on the to-do list stays marked.
        ...(todoId ? { todoId } : {}),
      });
    }
    // The owner's own next steps go onto their to-do list by themselves: only ones the write-up says are "You" (never one
    // it could not place), at most a few, each marked on its action so it is added once, however often it is written up.
    // Only the first write-up does: a rewrite (another template) words the same step differently, and would add it again.
    let made = 0;
    for (const action of meeting.actions === undefined ? actions : []) {
      if (action.todoId || action.owner?.toLowerCase() !== "you" || made >= MOST_AUTO_TODOS) continue;
      // What was said on the call is outside text, so a secret in it is left out of the title as it is from the page.
      action.todoId = await insertTodo(ctx, { title: (await scrubbed(ctx, action.text)).text.slice(0, 200), by: "assistant" });
      made++;
    }
    await ctx.db.patch(args.id, {
      ...(meeting.speakers ? { speakers } : {}),
      title, status: "done", typed, writtenRevision: revision, writtenAt: Date.now(), claim: undefined, claimedAt: undefined, attempts: 0,
      actions,
    });
    if (!meeting.peopleIds) await indexMeeting(ctx, args.id);
    // Regenerating the same notes must not trigger another run. Only pass
    // the internal id. Titles, notes and transcripts are untrusted data.
    if (!meeting.writtenAt) await ctx.runMutation(internal.jobs.onEvent, { meeting: args.id, event: `Meeting id: ${args.id}` });
    await ctx.scheduler.runAfter(0, internal.notify.app, { kind: "meeting", id: args.id, askedAt: Date.now() });
    return null;
  },
});

// --- The follow-up email ---------------------------------------------------------------------------

/** "Draft follow-up": a runner writes an email from the finished notes. The last draft stays on the meeting; asking again replaces it. */
export const draftFollowUp = mutation({
  args: { key: vKey, id: v.id("meetings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const meeting = await mine(ctx, args.id);
    if (meeting.status !== "done") throw new Error("A follow-up is drafted from finished notes.");
    const now = Date.now();
    const prior = meeting.followUp;
    if (prior?.state === "writing" && now - prior.at < FOLLOW_UP_TTL_MS) return null;
    // The earlier draft stays while the new one is written, and if it fails.
    await ctx.db.patch(args.id, { followUp: { state: "writing", at: now, ...(prior?.subject !== undefined ? { subject: prior.subject } : {}), ...(prior?.body !== undefined ? { body: prior.body } : {}), ...(prior?.writtenAt ? { writtenAt: prior.writtenAt } : {}) } });
    return null;
  },
});

/** Meetings waiting for a follow-up draft; only ids, as `pendingNotes`. */
export const pendingFollowUps = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Array<{ id: Id<"meetings">; engine?: EngineKind }>> => {
    await authenticate(ctx, args.token);
    if (await pausedAt(ctx)) return [];
    const engine = (await ctx.db.query("installation").first())?.meetingEngine;
    // Finished meetings, each a small row (words are in another table): a draft may be asked for on any of them.
    const rows = await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "done")).collect();
    return rows.filter((row) => row.followUp?.state === "writing" && !row.followUp.claim).slice(0, 3).map((row) => ({ id: row._id, ...(engine ? { engine } : {}) }));
  },
});

/** Take one, with what the email is written from: the notes without the owner's own typing, the action items and who was invited. */
export const claimFollowUp = mutation({
  args: { token: v.string(), id: v.id("meetings") },
  handler: async (ctx, args): Promise<{ claim: string; style: string[]; title: string; notes: string; actions: Array<{ text: string; owner?: string }>; attendees: string[] } | null> => {
    await authenticate(ctx, args.token);
    if (await pausedAt(ctx)) return null;
    const meeting = await ctx.db.get(args.id);
    if (meeting?.status !== "done" || meeting.followUp?.state !== "writing" || meeting.followUp.claim) return null;
    const claim = crypto.randomUUID();
    await ctx.db.patch(args.id, { followUp: { ...meeting.followUp, claim, claimedAt: Date.now() } });
    const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
    return {
      style: styleNotes(await ctx.db.query("writing").first()),
      claim, title: meeting.title, notes: sectionsOf(meeting, note?.content ?? "").summary.trim(),
      actions: (meeting.actions ?? []).map((action) => ({ text: action.text, ...(action.owner ? { owner: action.owner } : {}) })),
      attendees: meeting.attendees ?? [],
    };
  },
});

/** The draft, or why not. Saved as outside text, as the write-up is: a call's words are in it. */
export const finishFollowUp = mutation({
  args: { token: v.string(), id: v.id("meetings"), claim: v.string(), subject: v.optional(v.string()), body: v.optional(v.string()), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await authenticate(ctx, args.token);
    const meeting = await ctx.db.get(args.id);
    const prior = meeting?.followUp;
    if (!meeting || prior?.state !== "writing" || prior.claim !== args.claim) return null;
    const { claim: _claim, claimedAt: _claimedAt, ...kept } = prior;
    if (!args.body?.trim()) {
      await ctx.db.patch(args.id, { followUp: { ...kept, state: "failed", error: `Perry couldn't draft this: ${(args.error ?? "no answer").slice(0, 300)}` } });
      return null;
    }
    const subject = (await scrubbed(ctx, (args.subject ?? "").trim().slice(0, 200))).text;
    const body = (await scrubbed(ctx, args.body.trim().slice(0, 8000))).text;
    await ctx.db.patch(args.id, { followUp: { at: prior.at, state: "done", subject, body, writtenAt: Date.now() } });
    return null;
  },
});

// --- Perry's tools ---------------------------------------------------------------------------------

export const listForAgent = internalQuery({
  args: { chat: v.optional(v.id("conversations")) },
  handler: async (ctx, args): Promise<{ meetings: Array<{ id: string; title: string; status: string; started: string; note?: string; link?: string }> } | { error: string }> => {
    const chat = args.chat ? await ctx.db.get(args.chat) : null;
    if (chat?.contactId) return { error: "Meetings are the owner's: a chat with someone else cannot read them." };
    const timeZone = await timezoneOf(ctx);
    const rows = await ctx.db.query("meetings").withIndex("by_started").order("desc").take(30);
    return {
      meetings: rows.filter((row) => row.status !== "asked").map((row) => ({
        id: row._id, title: row.title, status: row.status, started: new Date(row.startedAt).toLocaleString("en-US", { timeZone }),
        ...(row.noteId ? { note: row.noteId, link: noteHref(row.noteId) } : {}),
      })),
    };
  },
});

export const transcriptForAgent = internalQuery({
  args: { chat: v.optional(v.id("conversations")), id: v.string() },
  handler: async (ctx, args): Promise<{ title: string; transcript: string; note?: string } | { error: string }> => {
    const chat = args.chat ? await ctx.db.get(args.chat) : null;
    if (chat?.contactId) return { error: "Meetings are the owner's: a chat with someone else cannot read them." };
    const id = ctx.db.normalizeId("meetings", args.id);
    const meeting = id ? await ctx.db.get(id) : null;
    if (!meeting) return { error: "There is no meeting by that id; list_meetings shows them." };
    return { title: meeting.title, transcript: transcriptText(nameSegments(await segmentsOf(ctx, meeting._id), meeting.speakers, meeting.attendees, "Them")), ...(meeting.noteId ? { note: meeting.noteId } : {}) };
  },
});

// --- Keeping up ------------------------------------------------------------------------------------

/** A pet that stopped saying it is listening was cut off; an ask nobody took is dropped; a write-up nobody can do says so. */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    for (const row of await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).collect()) {
      // A phone that has stopped is waiting for its last pieces to be written down, which can take a while.
      const waiting = row.phone?.finishing && row.phone.pending > 0 && row.aliveAt > now - PIECES_STALL_MS;
      if (row.aliveAt < now - CUT_OFF_MS && !waiting) await closeOut(ctx, row, row.phone ? "The phone stopped sending this recording, so this is what was written down until then." : "Perry was cut off before this call ended, so this is what he heard until then.");
    }
    for (const row of await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "asked")).collect()) {
      if (row.startedAt < now - ASK_WAIT_MS) await removeMeeting(ctx, row._id);
    }
    for (const row of await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "writing")).collect()) {
      if ((row.endedAt ?? row.startedAt) < now - WRITING_TTL_MS) await ctx.db.patch(row._id, { status: "failed", error: "No engine was free to write this up. The transcript is safe; try again." });
      else if (row.claimedAt && row.claimedAt < now - CLAIM_MS) await ctx.db.patch(row._id, { claim: undefined, claimedAt: undefined });
    }
    for (const row of await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "done")).collect()) {
      if (row.followUp?.state === "writing" && (row.followUp.claimedAt ?? row.followUp.at) < now - FOLLOW_UP_TTL_MS) {
        const { claim: _claim, claimedAt: _claimedAt, ...kept } = row.followUp;
        await ctx.db.patch(row._id, { followUp: { ...kept, state: "failed", error: "No engine was free to draft this. Try again." } });
      }
    }
    return null;
  },
});

/** Calendar recommendations stay available in the dashboard even when the pet is offline. */
export const worthReading = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    return !await pausedAt(ctx);
  },
});

/** A meeting moved by less than this is not worth a word. */
const MOVED_MS = 10 * 60_000;
/** Changes are told for meetings starting within this time from now. */
const CHANGE_WITHIN_MS = 7 * 24 * 3_600_000;

/** "Tue 15:00", on the owner's clock. */
const calendarTime = (at: number, timezone: string) => new Date(at).toLocaleString("en-GB", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** A change to a meeting that has not started and is within the week: a heads-up, once for that change. */
async function calendarChanged(ctx: MutationCtx, key: string, before: Doc<"upcomingMeetings">, text: string, now: number) {
  if (before.startsAt <= now || before.startsAt > now + CHANGE_WITHIN_MS) return;
  await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "headsUp", key, text, topic: `cal-${before._id}`, actions: [{ kind: "open", label: "Open meetings", to: "meeting" }] });
}

/** What the calendar says now, over what it said: a dismissal stays with its event, and an event no longer there goes. */
export const replaceUpcoming = internalMutation({
  args: {
    events: v.array(v.object({ eventId: v.string(), title: v.string(), startsAt: v.number(), endsAt: v.number(), joinUrl: v.optional(v.string()), attendees: v.optional(v.array(v.string())), attendeeEmails: v.optional(v.array(v.string())), description: v.optional(v.string()) })),
    calendar: v.optional(v.object({ at: v.number(), sources: v.array(v.string()) })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await ctx.db.query("installation").first();
    if (args.calendar && (install?.meetingCalendar?.at ?? 0) > args.calendar.at) return null;
    const rows = await ctx.db.query("upcomingMeetings").collect();
    const seen = new Set(args.events.map((event) => event.eventId));
    const byEvent = new Map(rows.map((row) => [row.eventId, row]));
    const timezone = zoneOf(install);
    const now = Date.now();
    // Told of only while the calendar is read from the same places as before: one disconnected takes its events away, and they were not cancelled.
    const before = install?.meetingCalendar;
    const same = Boolean(args.calendar && before && !before.error && args.calendar.sources.length === before.sources.length && args.calendar.sources.every((source) => before.sources.includes(source)));
    const gone = rows.filter((row) => !seen.has(row.eventId));
    for (const row of gone) {
      await ctx.db.delete(row._id);
      // A few, for something yet to start; a read that lost many at once is not the calendar's doing.
      if (same && gone.length <= 3) await calendarChanged(ctx, `cal:${row._id}:gone:${row.startsAt}`, row, `“${row.title}” (${calendarTime(row.startsAt, timezone)}) was moved or removed from your calendar.`, now);
    }
    const own = await ownerEmails(ctx);
    for (const item of args.events) {
      const event = withoutOwner(item, own);
      const row = byEvent.get(event.eventId);
      if (install?.learnPeople !== false && (!row || JSON.stringify([row.attendees, row.attendeeEmails]) !== JSON.stringify([event.attendees, event.attendeeEmails]))) {
        await learnGuests(ctx, event);
      }
      if (!row) await ctx.db.insert("upcomingMeetings", event);
      // Moved to another time, it is a new heads-up.
      else {
        await ctx.db.patch(row._id, { description: undefined, attendees: undefined, attendeeEmails: undefined, ...event, ...(row.startsAt !== event.startsAt ? { dismissedAt: undefined } : {}) });
        if (same && Math.abs(row.startsAt - event.startsAt) >= MOVED_MS) await calendarChanged(ctx, `cal:${row._id}:moved:${event.startsAt}`, row, `“${event.title}” moved from ${calendarTime(row.startsAt, timezone)} to ${calendarTime(event.startsAt, timezone)}.`, now);
      }
    }
    if (install && args.calendar) await ctx.db.patch(install._id, { meetingCalendar: args.calendar });
    return null;
  },
});

export const recommendations = query({
  args: { key: vKey },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    const now = Date.now();
    const events = (await ctx.db.query("upcomingMeetings").collect())
      .filter((event) => event.endsAt > now).sort((a, b) => a.startsAt - b.startsAt).slice(0, 20);
    return { events, calendar: install?.meetingCalendar ?? null, enabled: install?.meetingHeadsUp !== false };
  },
});

/** What a brief says of the earlier meetings that are this one again, and what is left from them. */
export type Brief = {
  agenda?: string;
  people: string[];
  before: Array<{ id: Id<"meetings">; title: string; startedAt: number; decisions: string[] }>;
  open: Array<{ text: string; owner?: string; meeting: Id<"meetings">; title: string }>;
};

/**
 * The brief for a calendar meeting: the last meetings with the same title or someone in common, what was decided there,
 * and the action items from them that are still undone (one with a to-do is undone until that to-do is ticked). Read when
 * opened on the Meetings page, and said once shortly before the meeting (`briefSweep`), from what is stored: no engine turn.
 */
export const brief = query({
  args: { key: vKey, eventId: v.string() },
  handler: async (ctx, args): Promise<Brief | null> => {
    assertDashboardKey(args.key);
    const event = await ctx.db.query("upcomingMeetings").withIndex("by_event", (q) => q.eq("eventId", args.eventId)).first();
    return event ? await briefOf(ctx, event) : null;
  },
});

async function briefOf(ctx: QueryCtx, event: Doc<"upcomingMeetings">, headsUp = false): Promise<Brief> {
    const past = (await ctx.db.query("meetings").withIndex("by_started").order("desc").take(300)).filter((meeting) => meeting.status === "done" && meeting.startedAt < event.startsAt && meeting.eventId !== event.eventId);
    const same = sameMeetings(event, past);
    const before: Brief["before"] = [];
    const open: Brief["open"] = [];
    for (const meeting of same) {
      const note = meeting.noteId ? await ctx.db.get(meeting.noteId) : null;
      before.push({ id: meeting._id, title: meeting.title, startedAt: meeting.startedAt, decisions: note ? decisionsIn(note.content) : [] });
      for (const action of meeting.actions ?? []) {
        if (!await promiseOpen(ctx, action.todoId)) continue;
        if (open.length < 8) open.push({ text: action.text, ...(action.owner ? { owner: action.owner } : {}), meeting: meeting._id, title: meeting.title });
      }
    }
    return { ...(event.description ? { agenda: event.description } : {}), before, open, people: await attendeeLines(ctx, event, headsUp) };
}

/** The brief is said this long before the meeting starts (a sweep every 5 minutes sees every meeting once in it). */
const BRIEF_BEFORE_MS = 10 * 60_000;

/** "Tue 12 Dec", on the owner's clock, for the day a meeting was held. */
const dayOf = (at: number, timezone: string) => new Date(at).toLocaleDateString("en-GB", { timeZone: timezone, weekday: "short", day: "numeric", month: "short" });

/**
 * Every 5 minutes (crons.ts): a calendar meeting about to start gets its brief once, as a heads-up (notify.notice) that
 * the phone and the pet show, if there is anything to say: an agenda, what was decided at the last ones like it, what is
 * still open from them. It is dropped once the meeting has begun, so a call hold never brings it late. One indexed read
 * of the installation row when nothing is near; the brief itself reads only what the Meetings page does.
 */
export const briefSweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install || install.paused?.at || !noticeOn(install.notices, "headsUp")) return null;
    const now = Date.now();
    const calendar = await ctx.db.query("upcomingMeetings").collect();
    if (calendar.some(event => event.startsAt <= now && now < event.endsAt)) await observe(ctx, "busy");
    const near = calendar.filter((event) => !event.dismissedAt && event.startsAt > now && event.startsAt - now <= BRIEF_BEFORE_MS);
    if (!near.length) return null;
    const timezone = await timezoneOf(ctx);
    for (const event of near) {
      const key = `meeting-brief:${event.eventId.slice(0, 120)}:${event.startsAt}`;
      if (await noticeSaid(ctx, key)) continue;
      const brief = await briefOf(ctx, event, true);
      if (!brief.agenda && !brief.people.length && !brief.before[0]?.decisions.length && !brief.open.length) continue;
      const lines = [`“${clip(event.title, 80)}” starts in ${Math.max(1, Math.round((event.startsAt - now) / 60_000))} minutes.`];
      if (brief.agenda) lines.push(`Agenda: ${clip(brief.agenda.replace(/\s+/g, " ").trim(), 200)}`);
      if (brief.people.length) lines.push(brief.people.slice(0, 4).join("\n"));
      const last = brief.before[0];
      if (last?.decisions.length) lines.push(`Decided last time (${dayOf(last.startedAt, timezone)}):\n${last.decisions.slice(0, 3).map((line) => `• ${clip(line, 120)}`).join("\n")}`);
      if (brief.open.length) lines.push(`Still open:\n${brief.open.slice(0, 3).map((item) => `• ${clip(item.text, 120)}${item.owner ? ` (${clip(item.owner, 40)})` : ""}`).join("\n")}${brief.open.length > 3 ? `\n…and ${brief.open.length - 3} more.` : ""}`);
      await ctx.scheduler.runAfter(0, internal.notify.notice, {
        kind: "headsUp", key, topic: `meeting-brief-${event._id}`, text: lines.join("\n\n"),
        actions: [{ kind: "open", label: "Open meeting", to: "meeting" }], expiresAt: event.startsAt,
      });
    }
    return null;
  },
});

export const calendarStatus = internalMutation({
  args: { at: v.number(), sources: v.array(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const install = await ctx.db.query("installation").first();
    if (install && (install.meetingCalendar?.at ?? 0) <= args.at) await ctx.db.patch(install._id, { meetingCalendar: args });
  },
});

export const refreshCalendar = action({
  args: { key: vKey },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await ctx.runAction(internal.meetings.syncCalendar, { force: true });
    return null;
  },
});

/** Composio uses the account selected for each toolkit, as it does for other connected tools. */
export const syncCalendar = internalAction({
  args: { force: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!args.force && !await ctx.runQuery(internal.meetings.worthReading, {})) return null;
    const now = Date.now();
    const connected = await ctx.runAction(internal.composio.connectors, {});
    const sources = connected.connectors.filter((item) => item.slug === "googlecalendar" || item.slug === "outlook").map((item) => item.slug);
    try {
      if (connected.configured && connected.error) throw new Error("Calendar connections could not be read. Check Composio in Apps & skills and refresh.");
      const events: Upcoming[] = [];
      const copies = new Set<string>();
      const pages = async (slug: string, input: Record<string, unknown>, tokenName: string) => {
        const items: Record<string, unknown>[] = [];
        let token: string | undefined;
        // A broken continuation must never loop forever or silently replace a complete snapshot.
        for (let page = 0; page < 10; page++) {
          const answer = await ctx.runAction(internal.composio.execute, { slug, calendarRefresh: true, readOnly: true, args: { ...input, ...(token ? { [tokenName]: token } : {}) } });
          if (!answer.ok) throw new Error("A calendar could not be read. Check its connection and permissions in Apps & skills, then refresh. Previous recommendations are kept until they end.");
          const body = calendarPage(answer.data);
          items.push(...calendarItems(body) as Record<string, unknown>[]);
          const next = body.next_page_token ?? body.nextPageToken;
          if (next === undefined || next === null || next === "") {
            if (body["@odata.nextLink"]) throw new Error("The calendar returned an unsupported continuation. Refresh after updating its Composio toolkit.");
            return items;
          }
          if (typeof next !== "string" || next === token) break;
          token = next;
        }
        throw new Error("This calendar has too many pages to refresh at once. Previous recommendations are kept.");
      };
      for (const source of sources) {
        const google = source === "googlecalendar";
        const calendars = await pages(google ? "GOOGLECALENDAR_LIST_CALENDARS" : "OUTLOOK_LIST_CALENDARS", google ? { max_results: 250, min_access_role: "reader" } : { user_id: "me", top: 100 }, "page_token");
        // Hidden calendars, and other people's calendars the owner can only read, are not the owner's meetings:
        // an invite the owner has is on the owner's own calendar too.
        const selected = calendars.filter((calendar) => typeof calendar.id === "string" && !calendar.deleted
          && (google ? calendar.selected !== false && calendar.accessRole !== "reader" : calendar.canEdit !== false))
          // In the same order every refresh, so a meeting on two calendars keeps the copy its dismissal was saved on.
          .sort((a, b) => Number(b.primary === true) - Number(a.primary === true) || String(a.id).localeCompare(String(b.id)));
        if (selected.length > 30) throw new Error("More than 30 calendars are selected. Reduce the visible calendars and refresh.");
        for (const calendar of selected) {
          const start = new Date(now - 60 * 60_000).toISOString();
          const end = new Date(now + LOOK_AHEAD_MS).toISOString();
          const rows = await pages(google ? "GOOGLECALENDAR_EVENTS_LIST" : "OUTLOOK_LIST_USER_CALENDAR_VIEW", google
            ? { calendarId: calendar.id, timeMin: start, timeMax: end, singleEvents: true, orderBy: "startTime", maxResults: 250 }
            : { user_id: "me", calendar_id: calendar.id, startDateTime: start, endDateTime: end, top: 100, select: ["id", "subject", "start", "end", "attendees", "isCancelled", "isAllDay", "responseStatus", "onlineMeeting", "onlineMeetingUrl", "bodyPreview"] }, google ? "pageToken" : "page_token");
          for (const event of meetingsIn(rows).filter((event) => event.endsAt > now && event.startsAt < now + LOOK_AHEAD_MS)) {
            // One Google meeting on two of the owner's calendars keeps one ID; it is one heads-up, not one per calendar.
            const copy = JSON.stringify([source, event.eventId, event.startsAt]);
            if (google && copies.has(copy)) continue;
            copies.add(copy);
            events.push({ ...event, eventId: JSON.stringify([source, calendar.id, event.eventId]) });
          }
        }
      }
      await ctx.runMutation(internal.meetings.replaceUpcoming, { events, calendar: { at: now, sources } });
    } catch (error) {
      await ctx.runMutation(internal.meetings.calendarStatus, { at: now, sources, error: error instanceof Error ? error.message : "Calendar refresh failed. Try again." });
    }
    return null;
  },
});
