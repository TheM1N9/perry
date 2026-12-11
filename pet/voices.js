/**
 * The voices Perry has been told the names of, kept in one small file on THIS
 * computer (~/.perry/voices/): a voiceprint is a few hundred numbers about how
 * someone sounds, never the sound itself. Nothing here is synced to the phone
 * or the cloud, sent to an engine, or put in a transcript (server/sync leaves the
 * folder alone, being outside the database), and the owner can list, delete one or
 * delete all of them in Settings → Meetings.
 *
 *   people.json            { owner?, people: { "Priya": { vector, seconds, at } } }
 *   meetings/<id>.json     what one meeting's speakers sounded like, until it is named or it ages out
 *
 * The pet (which listens) and Perry's server (which names, and writes phone calls
 * down) both read and write it, a whole small file at a time.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A voice's centroid stops weighing more than this much speech, so it can follow a voice that changes (a new microphone, a cold). */
const MOST_SECONDS = 900;
/** A meeting's voiceprints are kept this long, or until this many newer ones, for naming a speaker later. */
const MEETING_KEEP_MS = 14 * 24 * 60 * 60_000;
const MEETINGS_KEPT = 60;

export const voicesDir = (home) => join(home, "voices");

function write(path, value) {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, path);
  try { chmodSync(path, 0o600); } catch { /* Windows has no such modes. */ }
}

function read(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    // A damaged file is a voice forgotten, not a meeting that cannot be recorded.
    if (error?.code !== "ENOENT") console.error(`could not read ${path}: ${error}`);
    return fallback;
  }
}

const sound = (print) => print && Array.isArray(print.vector) && print.vector.length > 0 && print.vector.every(Number.isFinite) && Number.isFinite(print.seconds);
const unit = (vector) => {
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / length);
};

/** What is on file: { owner?, people } with vectors only for those that are whole. */
export function readVoices(dir) {
  const file = read(join(dir, "people.json"), {});
  const people = {};
  for (const [name, print] of Object.entries(file.people ?? {})) if (sound(print)) people[name] = print;
  return { ...(sound(file.owner) ? { owner: file.owner } : {}), people };
}

/** More of someone's voice: joined to what is known, by how much speech each has. */
function blend(known, vector, seconds) {
  if (!known) return { vector, seconds: Math.min(seconds, MOST_SECONDS), at: Date.now() };
  const total = known.seconds + seconds;
  const mixed = known.vector.map((value, i) => value * known.seconds + vector[i] * seconds);
  return { vector: unit(mixed), seconds: Math.min(total, MOST_SECONDS), at: Date.now() };
}

/** Remember this voice under this name (a name already there, in any case, gets more of it). */
export function remember(dir, name, print) {
  const clean = String(name).trim().slice(0, 60);
  if (!clean || !sound(print)) return false;
  const file = readVoices(dir);
  const key = Object.keys(file.people).find((each) => each.toLowerCase() === clean.toLowerCase()) ?? clean;
  file.people[key] = blend(file.people[key], print.vector, print.seconds);
  write(join(dir, "people.json"), file);
  return true;
}

/** The owner's own voice, from their microphone. */
export function rememberOwner(dir, print) {
  if (!sound(print)) return false;
  const file = readVoices(dir);
  file.owner = blend(file.owner, print.vector, print.seconds);
  write(join(dir, "people.json"), file);
  return true;
}

/** Who is remembered, newest first, without any of the numbers. */
export function listVoices(dir) {
  const { owner, people } = readVoices(dir);
  return {
    owner: owner ? { seconds: Math.round(owner.seconds), at: owner.at } : null,
    people: Object.entries(people).map(([name, print]) => ({ name, seconds: Math.round(print.seconds), at: print.at })).sort((a, b) => b.at - a.at),
  };
}

/** Forget one person (or `owner`'s own voice with `{ owner: true }`). */
export function forget(dir, name, { owner = false } = {}) {
  const file = readVoices(dir);
  if (owner) delete file.owner;
  else for (const key of Object.keys(file.people)) if (key.toLowerCase() === String(name).trim().toLowerCase()) delete file.people[key];
  write(join(dir, "people.json"), file);
}

/** Forget everyone, and what is kept of past meetings' voices. */
export function forgetAll(dir) {
  rmSync(dir, { recursive: true, force: true });
}

// --- A meeting's voices ----------------------------------------------------------------------------

const meetingFile = (dir, id) => join(dir, "meetings", `${String(id).replace(/[^A-Za-z0-9_-]/g, "")}.json`);

/** What a meeting's speakers sounded like: { clusters, prints: { s1: { vector, seconds } }, owner? }. */
export const readMeeting = (dir, id) => read(meetingFile(dir, id), null);

export function saveMeeting(dir, id, value) {
  write(meetingFile(dir, id), { ...value, at: Date.now() });
  pruneMeetings(dir);
}

export function dropMeeting(dir, id) {
  rmSync(meetingFile(dir, id), { force: true });
}

/** Meetings' voiceprints older than two weeks, or beyond the newest sixty, go. */
export function pruneMeetings(dir) {
  const folder = join(dir, "meetings");
  if (!existsSync(folder)) return;
  const files = readdirSync(folder).filter((name) => name.endsWith(".json")).map((name) => ({ name, at: statSync(join(folder, name)).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const [index, file] of files.entries()) if (index >= MEETINGS_KEPT || file.at < Date.now() - MEETING_KEEP_MS) rmSync(join(folder, file.name), { force: true });
}
