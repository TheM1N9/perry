import assert from "node:assert/strict";

const now = Date.now();
let fail = false;
let moved = false;
let disconnected = false;
export const calendarCalls = [];
const event = (id, extra = {}) => ({ id, summary: "CI calendar meeting", start: { dateTime: new Date(now + (moved ? 120_000 : 60_000)).toISOString() }, end: { dateTime: new Date(now + 3_600_000).toISOString() }, hangoutLink: "https://meet.google.com/abc-defg-hij", attendees: [{ displayName: "CI colleague", email: "ci@example.test" }], ...extra });
const def = (handler) => ({ perryFunction: true, kind: "action", visibility: "internal", handler });

// Only the external Composio boundary is substituted. Sync, auth, SQLite, queries,
// dashboard requests and pet handoff all run through the production backend.
export const calendarConnector = {
  connectors: def(async () => ({ configured: true, connectors: disconnected ? [] : [{ slug: "googlecalendar" }, { slug: "outlook" }] })),
  execute: def(async (_ctx, { slug, args }) => {
    calendarCalls.push({ slug, args });
    if (fail) return { ok: false, error: "Synthetic provider unavailable" };
    // A colleague's calendar the owner can only read, and a hidden one: neither holds the owner's meetings.
    if (slug === "GOOGLECALENDAR_LIST_CALENDARS") return { ok: true, data: { items: args.page_token ? [{ id: "secondary", selected: true }, { id: "colleague", selected: true, accessRole: "reader" }, { id: "hidden", selected: false, accessRole: "owner" }] : [{ id: "primary", selected: true, primary: true, accessRole: "owner" }], ...(args.page_token ? {} : { next_page_token: "calendars-two" }) } };
    if (slug === "GOOGLECALENDAR_EVENTS_LIST") return { ok: true, data: { items: args.pageToken ? [event("next-page")] : args.calendarId === "colleague" || args.calendarId === "hidden" ? [event(`${args.calendarId}-meeting`)] : [
      // The same meeting on two of the owner's calendars keeps one ID.
      event("shared-id"), ...(args.calendarId === "secondary" ? [event("secondary-only")] : []),
      event("cancelled", { status: "cancelled" }), event("declined", { attendees: [{ self: true, responseStatus: "declined" }] }),
      event("tentative", { attendees: [{ self: true, responseStatus: "tentative" }, { email: "ci@example.test" }] }),
      event("room-only", { hangoutLink: undefined, attendees: [{ self: true, responseStatus: "accepted" }, { email: "room@resource.calendar.google.com", displayName: "Room 4", resource: true }] }),
      event("all-day", { start: { date: "2026-11-04" } }), event("focus", { eventType: "focusTime" }), event("backwards", { end: { dateTime: new Date(now).toISOString() } }),
      event("unsafe", { hangoutLink: "https://meet.google.com.evil.test/", attendees: [] }),
    ], ...(!args.pageToken && args.calendarId === "primary" ? { nextPageToken: "events-two" } : {}) } };
    if (slug === "OUTLOOK_LIST_CALENDARS") return { ok: true, data: { value: [{ id: "outlook-calendar" }, { id: "outlook-shared", canEdit: false }] } };
    if (slug === "OUTLOOK_LIST_USER_CALENDAR_VIEW") {
      const outlook = (id, extra = {}) => ({ id, subject: "CI Outlook meeting", start: { dateTime: new Date(now + 180_000).toISOString().replace(/Z$/, ""), timeZone: "UTC" }, end: { dateTime: new Date(now + 3_600_000).toISOString().replace(/Z$/, ""), timeZone: "UTC" }, onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/ci" }, ...extra });
      return { ok: true, data: { response_data: { value: args.calendar_id === "outlook-shared" ? [outlook("outlook-shared-meeting")] : [outlook("shared-id"),
        outlook("outlook-tentative", { responseStatus: { response: "tentativelyAccepted" } }),
        outlook("outlook-room-only", { onlineMeeting: null, attendees: [{ type: "resource", emailAddress: { name: "Room 4", address: "room4@example.test" } }] })] } } };
    }
    throw new Error(`Unexpected calendar call ${slug}`);
  }),
};

export async function calendarFlow(call, key, check) {
  await call("meetings:refreshCalendar", { key });
  let data = await call("meetings:recommendations", { key });
  check("calendar lists and event pages include secondary calendars and Outlook", data.events.length === 4 && calendarCalls.some(({ args }) => args.calendarId === "secondary") && calendarCalls.some(({ args }) => args.pageToken === "events-two"));
  check("calendar event IDs are scoped and unwanted invites filtered", new Set(data.events.map((event) => event.eventId)).size === 4 && !data.calendar.error);
  const ids = data.events.map((event) => JSON.parse(event.eventId));
  check("calendar heads-ups skip maybes, room-only bookings, colleagues' and hidden calendars, and second copies",
    !ids.some(([, calendar, id]) => /tentative|room-only|colleague|hidden|outlook-shared/.test(`${calendar} ${id}`))
    && ids.filter(([source, , id]) => source === "googlecalendar" && id === "shared-id").length === 1 && ids.some(([, , id]) => id === "secondary-only"));
  await call("meetings:replaceUpcoming", { events: [], calendar: { at: data.calendar.at - 1, sources: [] } });
  check("an older overlapping refresh cannot erase newer recommendations", (await call("meetings:recommendations", { key })).events.length === 4);
  const first = data.events[0];
  await call("meetings:dismissUpcoming", { key, eventId: first.eventId });
  await call("meetings:refreshCalendar", { key });
  check("calendar dismissal survives refresh", !(await call("meetings:pet", { key })).upcoming.some((event) => event.eventId === first.eventId));
  fail = true;
  await call("meetings:refreshCalendar", { key });
  data = await call("meetings:recommendations", { key });
  check("failed refresh keeps previous meetings and reports stale data", data.events.length === 4 && Boolean(data.calendar.error));
  fail = false;
  moved = true;
  await call("meetings:refreshCalendar", { key });
  check("moving an event allows a new heads-up", (await call("meetings:pet", { key })).upcoming.some((event) => event.eventId === first.eventId));
  await call("todos:presence", { key, idleSeconds: 0 });
  const asked = await call("meetings:ask", { key, eventId: first.eventId });
  assert.ok(asked.id);
  const started = await call("meetings:start", { key, askedId: asked.id });
  const view = await call("meetings:get", { key, id: started.id });
  check("dashboard request preserves calendar title, attendees and join link", view.title === first.title && view.attendees.includes("CI colleague") && view.joinUrl === first.joinUrl);
  await call("meetings:abandon", { key, id: started.id });
  await assert.rejects(call("meetings:refreshCalendar", { key: "wrong-key" }), /key/i);
  check("calendar refresh requires the owner key", true);
  disconnected = true;
  await call("meetings:refreshCalendar", { key });
  check("disconnected calendars clear recommendations", !(await call("meetings:recommendations", { key })).events.length);
  disconnected = false;
  moved = false;
  await call("meetings:refreshCalendar", { key });
  await call("meetings:setSettings", { key, headsUp: false });
  const before = calendarCalls.length;
  await call("meetings:syncCalendar", {});
  check("scheduled calendar refresh continues without desktop heads-ups", calendarCalls.length > before && (await call("meetings:recommendations", { key })).events.length === 4 && !(await call("meetings:pet", { key })).headsUp);
  await call("pause:set", { key, paused: true });
  const paused = calendarCalls.length;
  await call("meetings:syncCalendar", {});
  check("scheduled calendar refresh respects pause", calendarCalls.length === paused);
  await call("pause:set", { key, paused: false });
  await call("meetings:setSettings", { key, headsUp: true });
}
