/**
 * What meetings' server, runner and pages share: how a write-up is shaped, how
 * a transcript reads, and what in a calendar counts as a meeting to join. Pure
 * functions with no server imports.
 */

export const MEETING_TEMPLATES = {
  general: {
    label: "General",
    guidance: "Sections: Summary (a few sentences), Decisions, Discussion (grouped by topic), and Next steps. Leave out any section with nothing in it.",
  },
  oneOnOne: {
    label: "1:1",
    guidance: "Sections: How things are going, What came up, Feedback (either way), and Next steps. Keep it plain and personal; leave out any section with nothing in it.",
  },
  sales: {
    label: "Sales call",
    guidance: "Sections: About them (their company and role), What they need, Objections and worries, Budget and timing, and Next steps. Leave out any section with nothing in it.",
  },
  standup: {
    label: "Standup",
    guidance: "Group by person where you can tell who is speaking: what they finished, what is next, and what is in their way. End with Blockers to follow up on.",
  },
} as const;

export type MeetingTemplate = keyof typeof MEETING_TEMPLATES;
export const DEFAULT_TEMPLATE: MeetingTemplate = "general";
export const templateOf = (id?: string): MeetingTemplate => (id && Object.prototype.hasOwnProperty.call(MEETING_TEMPLATES, id) ? (id as MeetingTemplate) : DEFAULT_TEMPLATE);

/** The heading the owner's own typing goes under, kept word for word below what Perry writes. */
export const TYPED_HEADING = "Your notes";
/** Past this much text, a transcript is written up in parts (runner/meeting-notes.ts). */
export const MEETING_PART_CHARS = 90_000;

/** `name` is what the line is labelled with once speakers are known (nameSegments); without it, the side is. */
export type Spoken = { source: "you" | "them"; startMs: number; text: string; speaker?: string; name?: string };

/**
 * One voice on a call, by the id on its segments ("s1", "s2"…, made as voices are told apart). `source` is "you" for the
 * owner. A name is the owner's, or a remembered voice's (`recognised`, which "Not them" undoes), or the calendar's when
 * the call had one other person; `suggested` waits for the owner to say yes.
 */
export type SpeakerInfo = { name?: string; source: "you" | "them"; suggested?: string; recognised?: boolean; rejected?: boolean };
export type Speakers = Record<string, SpeakerInfo>;

/** "s3" → 3. */
const numberOf = (id: string) => Number(/^s(\d+)$/.exec(id)?.[1] ?? 0);
/** What an unnamed voice is called: "Speaker 3", by its id, so the write-up and the owner say the same. */
export const speakerLabel = (id: string) => `Speaker ${numberOf(id) || id}`;
/** The other person on a call with one other invitee, when one other voice was heard. */
export function onlyAttendee(speakers: Speakers | undefined, attendees: readonly string[] | undefined): string | undefined {
  const others = Object.values(speakers ?? {}).filter((speaker) => speaker.source !== "you");
  const [only] = attendees ?? [];
  return others.length === 1 && attendees?.length === 1 && !others[0].name && only?.trim() ? only.trim() : undefined;
}

/** What a speaker is called, and whether it is a real name (the owner's, a remembered voice's, or the calendar's). */
export function speakerName(id: string, speakers: Speakers | undefined, attendees?: readonly string[]): { label: string; named: boolean } {
  const info = speakers?.[id];
  if (!info) return { label: speakerLabel(id), named: false };
  if (info.name) return { label: info.name, named: true };
  if (info.source === "you") return { label: "You", named: true };
  const invited = onlyAttendee(speakers, attendees);
  return invited ? { label: invited, named: true } : { label: speakerLabel(id), named: false };
}

/** The segments with the name each line is said by, for the pages and the write-up. Lines from before voices were told apart keep their side. */
export function nameSegments<T extends { source: "you" | "them"; speaker?: string }>(segments: readonly T[], speakers: Speakers | undefined, attendees?: readonly string[], them = "Others"): Array<T & { name: string }> {
  return segments.map((segment) => ({
    ...segment,
    name: segment.speaker && speakers?.[segment.speaker] ? speakerName(segment.speaker, speakers, attendees).label : segment.source === "you" ? "You" : them,
  }));
}

/** What a speaker's incoming details change on the ones already known: new voices are added, and a remembered voice's name goes on one with none. */
export function withSpeakers(known: Speakers | undefined, incoming: Record<string, { source?: "you" | "them"; name?: string; recognised?: boolean }>): Speakers {
  const next: Speakers = { ...known };
  for (const [id, info] of Object.entries(incoming)) {
    if (!/^s\d{1,4}$/.test(id)) continue;
    const name = info.name?.trim().slice(0, 60);
    const had = next[id];
    if (!had) next[id] = { source: info.source ?? "them", ...(name ? { name, recognised: info.recognised === true } : {}) };
    else if (name && !had.name && !had.rejected) next[id] = { ...had, name, recognised: info.recognised === true };
    // A voice found to be the owner's, once enough of it was heard.
    if (info.source === "you" && next[id].source !== "you" && !next[id].name) next[id] = { ...next[id], source: "you" };
  }
  return next;
}

/**
 * What to tell the owner about a recording's sound, one line each: the computer's side missing says why (heard.systemWhy,
 * from the pet that recorded it) and what to do; rows from before the reason was kept get the plain line.
 */
export function heardLines(heard: { mic: boolean; system: boolean; systemWhy?: string } | undefined): string[] {
  if (!heard) return [];
  const lines: string[] = [];
  if (!heard.system && heard.systemWhy !== "phone") {
    lines.push(({
      permission: "Microphone only: macOS hasn’t allowed Perry to hear the computer’s sound. Open System Settings → Privacy & Security → Screen & System Audio Recording, turn Perry on under System Audio Recording Only, then start the next meeting.",
      "old-os": "Microphone only: hearing the computer’s sound needs macOS 14.2 or newer.",
      "missing-tool": "Microphone only: hearing the computer’s sound on Linux needs `parec` (the pulseaudio-utils package, which PipeWire also uses). Install it, then start the next meeting.",
      unsupported: "Microphone only: this computer can’t capture its own sound.",
      ended: "The computer’s sound stopped being captured partway through, so the other side is missing after that.",
    } as Record<string, string>)[heard.systemWhy ?? ""] ?? "Microphone only: the computer’s sound could not be captured.");
  }
  if (!heard.mic) lines.push("Computer sound only: the microphone could not be captured.");
  return lines;
}

export function clockOf(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** Runs of one voice, in the order they were said. */
export function runsOf(segments: readonly Spoken[]): Spoken[] {
  const runs: Spoken[] = [];
  for (const segment of [...segments].sort((a, b) => a.startMs - b.startMs)) {
    const last = runs.at(-1);
    if (last?.source === segment.source && last.speaker === segment.speaker && last.name === segment.name) last.text = `${last.text} ${segment.text}`;
    else runs.push({ ...segment });
  }
  return runs;
}

const nameOf = (run: Spoken) => run.name ?? (run.source === "you" ? "You" : "Them");

/** The transcript as text: "[12:03] Priya: ...", a line for each turn of talking; "Them" for lines from before voices were told apart. */
export function transcriptText(segments: readonly Spoken[]): string {
  return runsOf(segments).map((run) => `[${clockOf(run.startMs)}] ${nameOf(run)}: ${run.text}`).join("\n");
}

/** What the page says beside its write-up: what Perry wrote, then the owner's own typing, unchanged. */
export function writtenUp(markdown: string, typed: string): string {
  const own = typed.trim();
  return own ? `${markdown.trim()}\n\n## ${TYPED_HEADING}\n\n${own}\n` : `${markdown.trim()}\n`;
}

// --- The calendar ---------------------------------------------------------------------------------

/**
 * Where a calendar may send the owner with one click. Anyone can send an
 * invite, so its link is someone else's words: only these hosts, over https.
 * pet/listen.js checks again before opening anything.
 */
const MEETING_HOSTS = /(^|\.)(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com)$/i;

export function joinable(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && MEETING_HOSTS.test(parsed.hostname) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

const LINK = /https:\/\/[^\s"'<>)\]]+/g;

export type Upcoming = { eventId: string; title: string; startsAt: number; endsAt: number; joinUrl?: string; attendees?: string[] };

type CalendarEvent = {
  id?: unknown; summary?: unknown; status?: unknown; eventType?: unknown; location?: unknown; description?: unknown; hangoutLink?: unknown;
  subject?: unknown; isCancelled?: unknown; isAllDay?: unknown; responseStatus?: { response?: unknown };
  onlineMeeting?: { joinUrl?: unknown }; onlineMeetingUrl?: unknown; bodyPreview?: unknown;
  start?: { dateTime?: unknown; timeZone?: unknown }; end?: { dateTime?: unknown; timeZone?: unknown };
  conferenceData?: { entryPoints?: Array<{ entryPointType?: unknown; uri?: unknown }> };
  attendees?: Array<{ email?: unknown; displayName?: unknown; self?: unknown; responseStatus?: unknown; resource?: unknown; type?: unknown; emailAddress?: { name?: unknown; address?: unknown } }>;
};

/** The event list, wherever the connector put it. */
export function calendarPage(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("The calendar returned an invalid page.");
  const body = data as Record<string, unknown>;
  if (["items", "events", "value", "calendars"].some((key) => Array.isArray(body[key]))) return body;
  for (const key of ["response_data", "data"]) if (body[key]) return { ...body, ...calendarPage(body[key]) };
  throw new Error("The calendar returned no event or calendar list.");
}

export function calendarItems(data: unknown): CalendarEvent[] {
  if (Array.isArray(data)) return data as CalendarEvent[];
  if (!data || typeof data !== "object") return [];
  const body = calendarPage(data);
  for (const key of ["items", "events", "value", "calendars"]) if (Array.isArray(body[key])) return body[key] as CalendarEvent[];
  return [];
}

function eventTime(value: CalendarEvent["start"]): number {
  if (typeof value?.dateTime !== "string") return NaN;
  // Graph returns UTC dateTime values without an offset. Never interpret those in the server's local zone.
  const text = value.dateTime;
  if (/(Z|[+-]\d\d:\d\d)$/i.test(text)) return Date.parse(text);
  return value.timeZone === "UTC" || value.timeZone === "Etc/UTC" ? Date.parse(`${text}Z`) : NaN;
}

/**
 * Meetings out of a Google Calendar or Outlook answer. An event is one when there is a
 * link to join or someone else on it; "Gym" with neither is not, nor is "Lunch" with
 * only a room booked. All-day events, focus time, and ones the owner said no or maybe to are not.
 */
export function meetingsIn(data: unknown): Upcoming[] {
  const found: Upcoming[] = [];
  for (const event of calendarItems(data)) {
    const startsAt = eventTime(event.start);
    const endsAt = eventTime(event.end);
    if (typeof event.id !== "string" || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) continue;
    if (event.status === "cancelled" || event.isCancelled || event.isAllDay || event.responseStatus?.response === "declined" || event.responseStatus?.response === "tentativelyAccepted" || (typeof event.eventType === "string" && event.eventType !== "default")) continue;
    const people = event.attendees ?? [];
    if (people.some((person) => person.self === true && (person.responseStatus === "declined" || person.responseStatus === "tentative"))) continue;
    const others = people.filter((person) => person.self !== true && person.resource !== true && person.type !== "resource");
    const text = [event.location, event.description, event.bodyPreview].filter((part) => typeof part === "string").join(" ");
    const joinUrl = [event.hangoutLink, event.onlineMeeting?.joinUrl, event.onlineMeetingUrl, ...(event.conferenceData?.entryPoints ?? []).filter((point) => point.entryPointType === "video").map((point) => point.uri), ...(text.match(LINK) ?? [])]
      .map(joinable).find(Boolean);
    if (!joinUrl && !others.length) continue;
    found.push({
      eventId: event.id,
      title: (typeof event.summary === "string" && event.summary.trim().slice(0, 160)) || (typeof event.subject === "string" && event.subject.trim().slice(0, 160)) || "Meeting",
      startsAt, endsAt,
      ...(joinUrl ? { joinUrl } : {}),
      ...(others.length ? { attendees: others.map((person) => String(person.displayName ?? person.email ?? person.emailAddress?.name ?? person.emailAddress?.address ?? "")).filter(Boolean).slice(0, 30) } : {}),
    });
  }
  return found;
}
