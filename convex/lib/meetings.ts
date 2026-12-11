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

/** A template's id: a built-in's key above, or the id of one the owner made (Settings → Meetings). */
export type MeetingTemplate = string;
export const DEFAULT_TEMPLATE: MeetingTemplate = "general";
/** A template the owner wrote, kept in the installation's settings beside the built-in ones. */
export type CustomTemplate = { id: string; label: string; guidance: string };
export type TemplateChoice = CustomTemplate & { custom: boolean };
export const TEMPLATE_LABEL_MAX = 40;
export const TEMPLATE_GUIDANCE_MAX = 1200;
export const TEMPLATES_MAX = 20;

const isBuiltIn = (id: string) => Object.prototype.hasOwnProperty.call(MEETING_TEMPLATES, id);
/** The id to use: the one named if it exists among the built-in and the owner's templates (one deleted since is not), else General. */
export const templateOf = (id?: string, custom: readonly CustomTemplate[] = []): MeetingTemplate => (id && (isBuiltIn(id) || custom.some((item) => item.id === id)) ? id : DEFAULT_TEMPLATE);
/** Every template to choose from: the built-in ones, then the owner's. */
export const templateChoices = (custom: readonly CustomTemplate[] = []): TemplateChoice[] => [
  ...Object.entries(MEETING_TEMPLATES).map(([id, item]) => ({ id, label: item.label, guidance: item.guidance, custom: false })),
  ...custom.map((item) => ({ ...item, custom: true })),
];
/** How to lay a write-up out for a template id, General when it no longer exists. */
export const guidanceOf = (id: string | undefined, custom: readonly CustomTemplate[] = []): string => {
  const key = templateOf(id, custom);
  return isBuiltIn(key) ? MEETING_TEMPLATES[key as keyof typeof MEETING_TEMPLATES].guidance : custom.find((item) => item.id === key)!.guidance;
};
/** A template as it may be saved, or why not: names are plain and distinct, guidance has a size. */
export function checkTemplate(input: { label: string; guidance: string }, others: readonly { label: string }[]): { label: string; guidance: string } {
  const label = input.label.trim().replace(/\s+/g, " ");
  const guidance = input.guidance.trim();
  if (!label || label.length > TEMPLATE_LABEL_MAX) throw new Error(`Name the template in 1 to ${TEMPLATE_LABEL_MAX} characters.`);
  if (!guidance || guidance.length > TEMPLATE_GUIDANCE_MAX) throw new Error(`Say how the notes should be laid out, in up to ${TEMPLATE_GUIDANCE_MAX} characters.`);
  const taken = new Set([...Object.values(MEETING_TEMPLATES).map((item) => item.label), ...others.map((item) => item.label)].map((name) => name.toLocaleLowerCase()));
  if (taken.has(label.toLocaleLowerCase())) throw new Error(`There is already a template called “${label}”.`);
  return { label, guidance };
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
/** The attendees the calendar gave as addresses; those it gave by name only have none to write to. */
export const emailsOf = (attendees: readonly string[] | undefined): string[] => [...new Set((attendees ?? []).map((item) => item.trim()).filter((item) => EMAIL.test(item)))];
/** A mailto: link for a draft: the subject and body encoded as mail clients read them, with line breaks as CRLF. */
export const mailtoHref = (to: readonly string[], subject: string, body: string): string =>
  `mailto:${to.map(encodeURIComponent).join(",").replace(/%40/g, "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\r?\n/g, "\r\n"))}`;

/** Words only, lower case: how a quote is looked for in what was said, however the transcription punctuated it. */
export const wordsOf = (text: string): string => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** What an action item's `at` and a transcript line's clock share: "12:03" or "1:02:03" as milliseconds into the call, or undefined. */
export function msOfClock(text: string): number | undefined {
  const parts = /^\s*\[?(\d{1,3}):(\d{2})(?::(\d{2}))?\]?\s*$/.exec(text);
  if (!parts) return undefined;
  const [, a, b, c] = parts;
  return (c === undefined ? Number(a) * 60 + Number(b) : Number(a) * 3600 + Number(b) * 60 + Number(c)) * 1000;
}

/** The heading the owner's own typing goes under, kept word for word below what Perry writes. */
export const TYPED_HEADING = "Your notes";
/** Past this much text, a transcript is written up in parts (runner/meeting-notes.ts). */
export const MEETING_PART_CHARS = 90_000;

export type Spoken = { source: "you" | "them"; startMs: number; text: string };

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
      "windows-permission": "Microphone only: Windows wouldn’t let Perry capture the computer’s sound. Check Settings → Privacy & security, and that no other app holds the sound device exclusively, then start the next meeting.",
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
    if (last?.source === segment.source) last.text = `${last.text} ${segment.text}`;
    else runs.push({ ...segment });
  }
  return runs;
}

const nameOf = (source: Spoken["source"]) => (source === "you" ? "You" : "Them");

/** The transcript as text: "[12:03] Them: ...", a line for each turn of talking. */
export function transcriptText(segments: readonly Spoken[]): string {
  return runsOf(segments).map((run) => `[${clockOf(run.startMs)}] ${nameOf(run.source)}: ${run.text}`).join("\n");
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
