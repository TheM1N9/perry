import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

/**
 * The only thing that runs when nobody is talking to Assistant.
 *
 * Monitors are checked on a fixed tick and each one decides for itself whether
 * it is due, which keeps the schedule in the database where the agent can edit
 * it rather than in this file where it cannot.
 */
const crons = cronJobs();

crons.interval(
  "check monitors",
  { minutes: 5 },
  internal.web.checkMonitors,
  {},
);

// Tell the owner when an engine they rely on is signed out or near its plan's limit (engineHealth.ts).
crons.interval("check the engines", { minutes: 5 }, internal.engineHealth.sweep, {});

// Tell the owner when no computer of theirs has been seen for a while, and when one is back (computerHealth.ts).
crons.interval("check the computers", { minutes: 5 }, internal.computerHealth.sweep, {});

// A meeting's brief, once, shortly before it starts (meetings.ts, briefSweep).
crons.interval("brief the next meeting", { minutes: 5 }, internal.meetings.briefSweep, {});

// A day after a call, what the owner said they would do and has not put on their to-dos (followUps.ts).
crons.interval("follow up on calls", { hours: 1 }, internal.followUps.sweep, {});

// The daily brief, at the owner's time (brief.ts): reads one row until it is time.
crons.interval("send the daily brief", { minutes: 5 }, internal.brief.sweep, {});

// Proactivity: scheduled jobs and the heartbeat. Each job decides if it is due.
crons.interval("run due jobs", { minutes: 1 }, internal.jobs.tick, {});

// The owner's to-dos: reminders on the phone for what comes due while they are away from the pet.
crons.interval("remind of to-dos", { minutes: 1 }, internal.todos.tick, {});

// Brain's archive: lines unused past the owner's age, or past the time they held until (archive.ts).
crons.interval("archive unused lines", { hours: 6 }, internal.archive.run, {});

// Search by meaning: vectors for memories that have none yet (memories.embedMissing).
crons.interval("embed memories", { minutes: 10 }, internal.memories.embedMissing, {});

// Perry's own messages that waited (quiet hours, the day's limit), once they may go (notify.ts).
crons.interval("release held messages", { minutes: 1 }, internal.notify.releaseHeld, {});

// Background tasks: start the next queued one when none is running (tasks.ts).
crons.interval("start queued tasks", { minutes: 1 }, internal.tasks.tick, {});

// Durable turns: retry unfinished finalizing, and release what an offline runner abandoned.
crons.interval("recover turns", { seconds: 30 }, internal.recovery.sweep, {});
crons.interval("expire desktop screenshots", { seconds: 30 }, internal.media.sweepScreenshots, {});

// Perry's own updates: the day's check, the night's update, and how the last one went (updates.ts).
crons.interval("keep Perry up to date", { minutes: 1 }, internal.updates.tick, {});

// The iPhone app's updates, for a Perry run from git: a release carries its own (phoneApp.ts).
crons.interval("get the phone app's update", { minutes: 1 }, internal.phoneApp.tick, {});

// The Library: files Perry wrote in his files folder, and letting go of files no longer here (library.ts).
crons.interval("keep the Library up to date", { minutes: 10 }, internal.library.sync, {});

// Meetings: one a pet stopped listening to, an ask nobody took, and the calendar for the pet's heads-up (meetings.ts).
crons.interval("look after meetings", { minutes: 1 }, internal.meetings.sweep, {});
crons.interval("read the calendar for meetings", { minutes: 5 }, internal.meetings.syncCalendar, {});

// Look for routines in recent owner chats. No engine calls or per-message work.
crons.interval("spot routines", { hours: 6 }, internal.routines.sweep, {});

// Settled chats (settle.ts): settle chats idle past the owner's days, and delete settled ones kept past theirs.
crons.interval("settle idle chats", { hours: 1 }, internal.settle.sweep, {});

// People's Telegram photos, kept in Perry's storage and asked for again now and then (avatars.ts). WhatsApp's come
// over its own connection (server/whatsapp.ts).
crons.interval("refresh people's photos", { minutes: 5 }, internal.avatars.refreshTelegram, {});

export default crons;
