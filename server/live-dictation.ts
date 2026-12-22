import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { HOME, isPrebuilt, perryRoot } from "../runner/home";

/**
 * Dictation as it is said, on a Mac with macOS 26 or later: Apple's own on-device speech recognition, through a small
 * helper (speech/Speech.swift). The browser sends what the microphone hears every fraction of a second (convex/speech.ts,
 * dictateLive) and is told the words so far. Nothing leaves this computer, as with Whisper (dictation.ts), which writes
 * a phrase down only once it is over and is what every other computer and language uses. PERRY_DICTATION=whisper keeps
 * to Whisper here too.
 */

const run = promisify(execFile);
const FOLDER = () => join(/*turbopackIgnore: true*/ perryRoot(), "server", "speech");
/** A microphone that stopped sending (its tab closed or lost its connection) is let go of after this long. */
const QUIET_MS = 15_000;
/** How long the last words may take to settle once the microphone closes. */
const SETTLE_MS = 5_000;
const MOST_AT_ONCE = 4;
/** After a build that failed, before the next. */
const RETRY_MS = 10 * 60_000;

/** macOS 26 is Darwin 25. */
const able = () => process.platform === "darwin" && parseInt(release(), 10) >= 25 && process.env.PERRY_DICTATION !== "whisper";

// --- The helper ------------------------------------------------------------------

let helper: Promise<string | null> | null = null;
/** The helper's path: in a release as it was built, in a checkout built once for each version of its source. Null without Xcode's tools. */
function theHelper(): Promise<string | null> {
  return helper ??= build().catch((error: unknown) => {
    console.error(`[perry] live dictation is off, Whisper writes instead: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    // Tried again later: the tools may have been busy, or come since.
    setTimeout(() => { helper = null; }, RETRY_MS).unref();
    return null;
  });
}

async function build(): Promise<string> {
  const there = (path: string) => access(/*turbopackIgnore: true*/ path).then(() => true, () => false);
  const shipped = join(/*turbopackIgnore: true*/ FOLDER(), "perry-speech");
  if (await there(shipped)) return shipped;
  // A release compiles nothing where it runs: one built without the helper has none.
  if (isPrebuilt()) throw new Error("this release was built without the speech helper.");
  const source = join(/*turbopackIgnore: true*/ FOLDER(), "Speech.swift");
  const cache = join(HOME, "speech");
  const path = join(/*turbopackIgnore: true*/ cache, createHash("sha256").update(await readFile(/*turbopackIgnore: true*/ source)).digest("hex").slice(0, 32));
  if (await there(path)) return path;
  await rm(/*turbopackIgnore: true*/ cache, { recursive: true, force: true }); // an older version's
  await mkdir(/*turbopackIgnore: true*/ cache, { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}`;
  try {
    await run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-O", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos26.0`, source, "-o", temp], { timeout: 120_000 });
    await rename(/*turbopackIgnore: true*/ temp, /*turbopackIgnore: true*/ path);
  } finally { await rm(/*turbopackIgnore: true*/ temp, { force: true }); }
  return path;
}

type Said = { status?: string; progress?: number; error?: string; draft?: string; final?: string; end?: boolean };
/** Each line the helper prints, as it prints it. */
function lines(child: ChildProcess, heard: (said: Said) => void) {
  let rest = "";
  child.stdout?.setEncoding("utf8").on("data", (text: string) => {
    rest += text;
    for (let end = rest.indexOf("\n"); end >= 0; end = rest.indexOf("\n")) {
      const line = rest.slice(0, end);
      rest = rest.slice(end + 1);
      try { heard(JSON.parse(line) as Said); } catch { /* not one of its lines */ }
    }
  });
}

// --- Apple's model ------------------------------------------------------------------

export type LiveState = { state: "ready" | "missing" | "none" } | { state: "downloading"; progress: number } | { state: "failed"; error: string };
/** Languages whose model is known to be here; one that isn't is asked about each time. */
const ready = new Set<string>();
/** The downloads under way, by language. */
const installs = new Map<string, { progress: number }>();
/** Why a language's last download did not finish, until it is asked for again. */
const failures = new Map<string, string>();

/** Whether words can be written down live in this language. `wait`: also for the helper's first build, which takes seconds; otherwise it is not ready until built. */
export async function liveState(locale: string | null, wait: boolean): Promise<LiveState> {
  if (!locale || !able()) return { state: "none" };
  if (ready.has(locale)) return { state: "ready" };
  const install = installs.get(locale);
  if (install) return { state: "downloading", progress: install.progress };
  const building = theHelper();
  const path = wait ? await building : await Promise.race([building, new Promise<null>((done) => setTimeout(done, 300, null))]);
  if (!path) return { state: "none" };
  try {
    const { stdout } = await run(path, ["status", locale], { timeout: 5_000 });
    const { status } = JSON.parse(stdout) as Said;
    if (status === "installed") { ready.add(locale); return { state: "ready" }; }
    const error = failures.get(locale);
    if (status === "supported" && error) return { state: "failed", error };
    return { state: status === "supported" ? "missing" : "none" };
  } catch { return { state: "none" }; }
}

/** Have macOS fetch Apple's model for the language, once; asking again while it does changes nothing. */
export async function installLive(locale: string): Promise<void> {
  if (installs.has(locale) || ready.has(locale)) return;
  const current = { progress: 0 };
  installs.set(locale, current);
  failures.delete(locale);
  try {
    const path = await theHelper();
    if (!path) return;
    await new Promise<void>((done) => {
      const child = spawn(path, ["install", locale], { stdio: ["ignore", "pipe", "ignore"] });
      lines(child, (said) => {
        if (said.progress !== undefined) current.progress = said.progress;
        if (said.status === "installed") ready.add(locale);
        if (said.error) {
          console.error(`[perry] Apple's speech model for ${locale} did not download: ${said.error}`);
          failures.set(locale, `The speech model didn't download: ${said.error}`);
        }
      });
      child.once("error", () => done());
      child.once("exit", () => done());
    });
  } finally { installs.delete(locale); }
}

// --- Listening --------------------------------------------------------------------------

type Listening = { child: ChildProcess; finals: string[]; draft: string; over: Promise<void>; ended: boolean; error?: string; quiet?: ReturnType<typeof setTimeout> };
const listening = new Map<string, Listening>();

async function listen(id: string, locale: string, words: string[]): Promise<Listening> {
  const path = await theHelper();
  if (!path) throw new Error("Live dictation isn't available on this computer.");
  if (listening.size >= MOST_AT_ONCE) throw new Error("Dictation is already on in several places. Stop one of them, then try again.");
  const child = spawn(path, ["listen", locale], { stdio: ["pipe", "pipe", "ignore"] });
  const current: Listening = { child, finals: [], draft: "", ended: false, over: Promise.resolve() };
  current.over = new Promise((done) => {
    const close = () => { clearTimeout(current.quiet); if (listening.get(id) === current) listening.delete(id); done(); };
    child.once("error", (error) => { current.error = error.message; close(); });
    child.once("close", close);
  });
  lines(child, (said) => {
    if (said.final !== undefined) { current.finals.push(said.final); current.draft = ""; }
    if (said.draft !== undefined) current.draft = said.draft;
    if (said.error) current.error = said.error;
    if (said.end) { current.ended = true; current.draft = ""; }
  });
  child.stdin!.on("error", () => { /* it ended: said by `over` */ });
  child.stdin!.write(`${JSON.stringify({ words })}\n`);
  listening.set(id, current);
  return current;
}

export type Heard = { finals: string[]; draft: string };

/**
 * The next of what the microphone heard, 16 kHz mono PCM16, and the words so far: those settled after the first `have`,
 * and what is still being heard. `start` is the first call for this id; `end` closes it, and answers once the last words have settled.
 */
export async function hear(id: string, options: { locale: string; words: string[] }, audio: Buffer, have: number, start: boolean, end: boolean): Promise<Heard> {
  let current = listening.get(id);
  if (!current) {
    // One that ended under the owner is a failure, not a fresh start, which would lose what was said before it: the page
    // still has that, and has it written down another way.
    if (!start) throw new Error("Dictation stopped unexpectedly.");
    if (end && !audio.length) return { finals: [], draft: "" };
    current = await listen(id, options.locale, options.words);
  }
  if (audio.length) current.child.stdin!.write(audio);
  clearTimeout(current.quiet);
  if (end) {
    current.child.stdin!.end();
    const late = setTimeout(() => current.child.kill(), SETTLE_MS);
    await current.over;
    clearTimeout(late);
    if (!current.ended) throw new Error(current.error ?? "Dictation stopped unexpectedly.");
  } else current.quiet = setTimeout(() => current.child.kill(), QUIET_MS);
  if (current.error) throw new Error(current.error);
  return { finals: current.finals.slice(have), draft: current.draft };
}

/** A whole phrase at once: Perry Live's, and what a live one failed on. */
export async function writeDown(audio: Buffer, options: { locale: string; words: string[] }): Promise<string> {
  return (await hear(randomUUID(), options, audio, 0, true, true)).finals.join("").trim();
}
