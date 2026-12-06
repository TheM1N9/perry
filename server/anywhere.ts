import { fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { anywhereAvailable } from "../convex/lib/anywhere";
import { decryptCredential, encryptCredential } from "../convex/lib/credential-encryption";
import { perryPort } from "../convex/lib/devices";
import { takesLoopback } from "../lib/tailscale-serve";
import type { Runtime } from "./runtime";
import { ANYWHERE_HEADER } from "./session";

/**
 * Reaching Perry from anywhere (convex/anywhere.ts): while it is on, one worker
 * (anywhere-worker.mjs) answers paired phones over iroh. This follows the
 * setting and the paired devices as they change, keeps the worker's list of
 * phones theirs, so a removed one is cut off at once, and starts the worker
 * again when it ends, waiting longer each time. Nothing here can stop Perry:
 * whatever fails is said in Settings and tried again.
 */

type Follow = { on: boolean; relays: string[] | null; key: string | null; state: "on" | "problem" | null; phones: Array<[string, string]> };
type Message = { type: "endpoint"; endpoint: string } | { type: "relay"; connected: boolean } | { type: "failed"; why: "load" | "bind" };
type Worker = { child: ChildProcess; phones: string; connected: boolean; failed?: "load" | "bind"; healthy?: ReturnType<typeof setTimeout>; ended: Promise<void> };

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 5 * 60_000;
/** What is set could not be read: asked again soon, as a phone may have been removed. */
const FOLLOW_RETRY_MS = 5_000;
/** Connected this long, a worker that ends is a new problem, not the last one again. */
const HEALTHY_MS = 60_000;
/** A worker asked to stop that hasn't is ended. */
const STOP_MS = 3_000;
const PROBLEMS = { load: "It couldn't start on this computer. Perry keeps trying.", bind: "It couldn't start. Perry keeps trying.", ended: "It stopped. Perry is starting it again." };

/** What the worker needs from the environment to run, and none of Perry's keys. */
const ENV = ["PATH", "HOME", "USERPROFILE", "SystemRoot", "windir", "TEMP", "TMP", "TMPDIR", "ELECTRON_RUN_AS_NODE"];

export function runAnywhere(runtime: Runtime, setMark: (mark: string | undefined) => void): () => Promise<void> {
  let worker: Worker | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let last = "";
  let closed = false;
  let busy: Promise<void> | null = null;
  let again = false;

  const report = (args: { endpoint?: string; state?: "starting" | "on" | "problem"; problem?: string }) =>
    void runtime.runMutation("anywhere:report", args, { internal: true }).catch((error) => console.error(`[perry] anywhere: could not note its state (${errorName(error)}).`));

  /** This computer's private key, in hex. One that no longer opens (joining a sync group changes what secrets are sealed with) is replaced. */
  async function keyOf(sealed: string | null): Promise<string | null> {
    if (sealed) {
      try { return decryptCredential("anywhere", sealed); } catch { console.warn("[perry] anywhere: this computer's key no longer opens, so it gets a new one."); }
    }
    await runtime.runMutation("anywhere:keepKey", { sealed: encryptCredential("anywhere", randomBytes(32).toString("hex")) }, { internal: true });
    // Kept first, then used: the change brings look() back with it.
    return null;
  }

  function start(key: string, now: Follow) {
    const mark = randomBytes(32).toString("hex");
    const host = process.env.PERRY_HOST?.trim() || "127.0.0.1";
    const child = fork(/*turbopackIgnore: true*/ process.env.PERRY_ANYWHERE_WORKER ?? resolve("server/anywhere-worker.mjs"), [], {
      windowsHide: true, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json",
      env: Object.fromEntries(ENV.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])) as NodeJS.ProcessEnv,
    });
    const current: Worker = { child, phones: JSON.stringify(now.phones), connected: false, ended: new Promise((done) => { child.once("exit", () => done()); child.once("error", () => { if (child.pid === undefined) done(); }); }) };
    worker = current;
    setMark(mark);
    child.on("message", (message: Message) => {
      if (worker !== current) return;
      // Up, and looking for a relay: whatever was wrong before is over.
      if (message.type === "endpoint") report({ endpoint: message.endpoint, state: "starting" });
      else if (message.type === "failed") current.failed = message.why;
      else {
        clearTimeout(current.healthy);
        current.connected = message.connected;
        if (message.connected) current.healthy = setTimeout(() => { failures = 0; }, HEALTHY_MS);
        report({ state: message.connected ? "on" : "starting" });
      }
    });
    // A message that can't be delivered is the worker ending, which "exit" tells.
    child.on("error", () => {});
    void current.ended.then(() => {
      clearTimeout(current.healthy);
      if (worker !== current) return;
      worker = null;
      setMark(undefined);
      if (closed) return;
      const wait = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** failures++);
      console.error(`[perry] anywhere: the worker ${current.failed ? `could not start (${current.failed})` : `ended (${child.signalCode ?? child.exitCode})`}; starting it again in ${wait / 1000} s.`);
      report({ state: "problem", problem: PROBLEMS[current.failed ?? "ended"] });
      if (retry) clearTimeout(retry);
      retry = setTimeout(() => { retry = null; look(); }, wait);
    });
    // To the worker alone: not its command line or environment, which other programs can read.
    child.send({ type: "start", key, relays: now.relays, host: takesLoopback(host) ? "127.0.0.1" : host, port: perryPort(), header: ANYWHERE_HEADER, mark, phones: now.phones }, () => {});
  }

  async function stop() {
    if (retry) { clearTimeout(retry); retry = null; }
    const current = worker;
    if (!current) return;
    worker = null;
    clearTimeout(current.healthy);
    if (current.child.connected) current.child.send({ type: "stop" }, () => {});
    const timer = setTimeout(() => current.child.kill("SIGKILL"), STOP_MS);
    await current.ended;
    clearTimeout(timer);
    // Known until it has gone: what it passed on last is still its phones'.
    setMark(undefined);
  }

  async function follow() {
    const now = (await runtime.runQuery("anywhere:follow", {}, { internal: true })).value as Follow;
    const on = now.on && anywhereAvailable() && !closed;
    // Opened each time, not only to start: joining a sync group leaves a running worker with a key that can't be read again.
    const key = on ? await keyOf(now.key) : null;
    if (on && !key) return;
    const settings = on ? JSON.stringify([now.key, now.relays]) : "";
    // Changed by the owner: a new start, not another try of the last one.
    if (settings !== last) { last = settings; failures = 0; await stop(); }
    if (!key || closed) return;
    if (worker) {
      const phones = JSON.stringify(now.phones);
      if (phones !== worker.phones) { worker.phones = phones; worker.child.send({ type: "phones", phones: now.phones }, () => {}); }
      // Set again as it was, or off and on before this looked: the same worker goes on, and Settings is told so.
      if (worker.connected && now.state !== "on") report({ state: "on" });
      return;
    }
    // Waiting to try again, unless the owner has set something since: then now.
    if (retry && now.state === "problem") return;
    if (retry) { clearTimeout(retry); retry = null; }
    start(key, now);
  }

  /** Follow what is set now; asked again while it does, once more after. */
  function look() {
    if (closed) return;
    if (busy) { again = true; return; }
    busy = (async () => {
      do {
        again = false;
        try { await follow(); } catch (error) {
          console.error(`[perry] anywhere: could not follow its settings (${errorName(error)}).`);
          retry ??= setTimeout(() => { retry = null; look(); }, FOLLOW_RETRY_MS);
        }
      } while (again && !closed);
      busy = null;
    })();
  }

  const changed = (tables: string[]) => { if (tables.includes("anywhere") || tables.includes("petDevices")) look(); };
  runtime.events.on("change", changed);
  // What the last run's worker said is over, however that run ended.
  report({ state: "starting" });
  look();
  return async () => {
    closed = true;
    runtime.events.off("change", changed);
    await stop();
    await busy;
    await stop();
  };
}

/** An error's kind alone: its message could hold an address. */
const errorName = (error: unknown) => error instanceof Error ? error.name : "Error";
