// Failure inventory: README.md ("calls.ts"). macOS only. Never opens a microphone: the only audio it makes is silence played out.
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The pet's call detector (pet/notice-calls.js) with the desktop helper's `--calls` mode (pet/computer/Mac.swift):
 *
 *   bun artifacts/idle-energy/calls.ts [out.json]
 *
 * The real helper, built from this checkout as releases build it: its first answer against the osascript probe's, what
 * it does at rest (answers, CPU, wakeups), an event (silence played out changes CoreAudio's process list), "p", and
 * stdin closing. Then the detector's scheduling against a stand-in helper that answers from a script: a calling app
 * holding the microphone, then letting go; a system service holding it; an older macOS; the helper dying; no helper.
 */
const REPO = resolve(import.meta.dirname, "../..");
const out = resolve(process.argv[2] ?? join(REPO, "artifacts/idle-energy/results/calls.json"));
if (process.platform !== "darwin") throw new Error("macOS only");
const work = mkdtempSync(join(tmpdir(), "perry-calls-"));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const checks: Array<{ name: string; passed: boolean; detail?: unknown }> = [];
const check = (name: string, passed: boolean, detail?: unknown) => { checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) }); console.log(`${passed ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`); };
const children: ChildProcess[] = [];
type Probe = { holders?: string[][]; windows?: Array<{ owner: string; title: string }>; unsupported?: string };

try {
  // --- The real helper ------------------------------------------------------------------------------------------
  const helper = join(work, "perry-computer");
  const built = Date.now();
  execFileSync("xcrun", ["swiftc", "-parse-as-library", "-target", "arm64-apple-macos13.0", "-O", join(REPO, "pet/computer/Mac.swift"), "-o", helper], { stdio: "inherit" });
  console.log(`built in ${Date.now() - built} ms`);
  const lines: Array<{ at: number; probe: Probe }> = [];
  const real = spawn(helper, ["--calls"], { stdio: ["pipe", "pipe", "ignore"] });
  children.push(real);
  const started = Date.now();
  let buffered = "";
  real.stdout!.setEncoding("utf8").on("data", (text: string) => {
    buffered += text;
    for (let cut = buffered.indexOf("\n"); cut >= 0; cut = buffered.indexOf("\n")) { lines.push({ at: Date.now(), probe: JSON.parse(buffered.slice(0, cut)) }); buffered = buffered.slice(cut + 1); }
  });
  for (let i = 0; i < 40 && !lines.length; i++) await sleep(50);
  const first = lines[0];
  check("first answer within 2 s, in the probe's shape", Boolean(first && first.at - started < 2000 && Array.isArray(first.probe.holders) && Array.isArray(first.probe.windows)), first && { ms: first.at - started, holders: first.probe.holders?.length });

  // The osascript probe (pet/notice-calls.js's own script) reads the same state: the same holders, by the same names.
  const source = readFileSync(join(REPO, "pet/notice-calls.js"), "utf8");
  const script = new Function("Buffer", `${source.slice(source.indexOf("const address = "), source.indexOf("}`;", source.indexOf("const MAC = ")) + 3)}; return MAC;`)(Buffer) as string;
  const viaOsascript = () => JSON.parse(execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" })) as Probe;
  const sameHolders = (a: Probe, b: Probe) => JSON.stringify([...(a.holders ?? [])].map((h) => h.join("|")).sort()) === JSON.stringify([...(b.holders ?? [])].map((h) => h.join("|")).sort());
  real.stdin!.write("p\n");
  const asked = Date.now();
  for (let i = 0; i < 40 && lines.length < 2; i++) await sleep(50);
  check('"p" is answered at once', lines.length >= 2 && lines[1].at - asked < 1000, lines[1] && { ms: lines[1].at - asked });
  const osa = viaOsascript();
  check("same holders as the osascript probe", Boolean(lines[1] && sameHolders(lines[1].probe, osa)), { helper: lines[1]?.probe.holders?.length, osascript: osa.holders?.length });

  // At rest: nothing to tell, so nothing is told, and it costs nothing.
  const cpu = (pid: number) => { const [m, s] = spawnSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim().split(":"); return Number(m) * 60 + Number(s); };
  const idlew = (pid: number) => Number(/^\s*\d+\s+(\d+)/m.exec(spawnSync("top", ["-l", "1", "-pid", String(pid), "-stats", "pid,idlew"], { encoding: "utf8" }).stdout.split("\n").filter((line) => /^\s*\d+\s+\d+/.test(line)).join("\n"))?.[1] ?? NaN);
  const rest = 30;
  const before = lines.length, cpu0 = cpu(real.pid!), wake0 = idlew(real.pid!);
  await sleep(rest * 1000);
  const quiet = { answers: lines.length - before, cpuSeconds: +(cpu(real.pid!) - cpu0).toFixed(2), idleWakeups: idlew(real.pid!) - wake0, rssMb: Number(spawnSync("ps", ["-o", "rss=", "-p", String(real.pid)], { encoding: "utf8" }).stdout.trim()) / 1024 };
  // Something else using audio on this Mac in the window would answer too: that is the helper working, not a failure, so the cost is what is checked.
  check(`at rest for ${rest} s: no CPU to speak of`, quiet.cpuSeconds <= 0.02, quiet);

  // Silence played out: a process starts and stops using audio (output only), so the process list changes and the
  // helper answers without being asked; nothing new holds a microphone, so no new holder appears.
  const silence = Buffer.alloc(44 + 32_000);
  silence.write("RIFF", 0); silence.writeUInt32LE(36 + 32_000, 4); silence.write("WAVEfmt ", 8); silence.writeUInt32LE(16, 16);
  silence.writeUInt16LE(1, 20); silence.writeUInt16LE(1, 22); silence.writeUInt32LE(16_000, 24); silence.writeUInt32LE(32_000, 28);
  silence.writeUInt16LE(2, 32); silence.writeUInt16LE(16, 34); silence.write("data", 36); silence.writeUInt32LE(32_000, 40);
  writeFileSync(join(work, "silence.wav"), silence);
  const mark = lines.length;
  const played = Date.now();
  // Not spawnSync: the helper's lines are timed as they arrive, which needs the event loop free.
  await new Promise((done) => spawn("/usr/bin/afplay", ["-v", "0", join(work, "silence.wav")], { stdio: "ignore" }).once("exit", done));
  await sleep(1000);
  const told = lines.slice(mark);
  check("an audio change is told without asking, within a second", told.length > 0 && told[0].at - played < 1500, { answers: told.length, ms: told[0] ? told[0].at - played : null });
  check("silence played out adds no microphone holder (no false positive)", told.every((line) => (line.probe.holders ?? []).every((h) => !h.some((name) => /afplay/i.test(name)))), told.map((line) => line.probe.holders?.length));

  real.stdin!.end();
  const ended = Date.now();
  await new Promise((done) => { if (real.exitCode !== null) done(null); real.once("exit", done); setTimeout(done, 3000); });
  check("stdin closing ends it", real.exitCode === 0 && Date.now() - ended < 2000, { code: real.exitCode, ms: Date.now() - ended });

  // --- The detector's scheduling, against a stand-in helper ---------------------------------------------------------
  // It answers each start and each "p" with the next probe of its script (the last one repeats), logs each "p" with its
  // time, and ends as the script says. osascript, should the detector fall back to it, is a stand-in on PATH that logs
  // each run and answers "no call".
  const bin = join(work, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "osascript"), `#!/bin/sh\necho "$(date +%s)" >> "${join(work, "osascript.log")}"\necho '{"holders":[],"windows":[]}'\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const standIn = (name: string, steps: Array<Probe | "exit">) => {
    const file = join(work, `${name}.cjs`);
    writeFileSync(file, `const steps = ${JSON.stringify(steps)}; let at = 0; const fs = require("fs");
const next = () => { const step = steps[Math.min(at++, steps.length - 1)]; if (step === "exit") process.exit(1); process.stdout.write(JSON.stringify(step) + "\\n"); if (step.unsupported) process.exit(0); };
next(); process.stdin.on("data", () => { fs.appendFileSync(${JSON.stringify(join(work, `${name}.asks`))}, Date.now() + "\\n"); next(); }); process.stdin.on("end", () => process.exit(0));`);
    const wrapper = join(work, name);
    writeFileSync(wrapper, `#!/bin/sh\nexec node ${JSON.stringify(file)}\n`, { mode: 0o755 });
    return wrapper;
  };
  const asks = (name: string) => { try { return readFileSync(join(work, `${name}.asks`), "utf8").trim().split("\n").filter(Boolean).map(Number); } catch { return []; } };
  const osascriptRuns = () => { try { return readFileSync(join(work, "osascript.log"), "utf8").trim().split("\n").filter(Boolean).length; } catch { return 0; } };
  const { noticeCalls } = await import(pathToFileURL(join(REPO, "pet/notice-calls.js")).href) as { noticeCalls: (changed: (call: { active: boolean; app?: string }) => void, onFailure?: (issue: unknown) => void, options?: { helper?: () => Promise<string | null> }) => () => void };
  const zoom = { holders: [["us.zoom.xos", "us.zoom.xos", "zoom.us"]], windows: [] };
  const service = { holders: [["com.apple.MediaRemoteUIService", "com.apple.MediaRemoteUIService", "MediaRemoteUIService"]], windows: [] };
  const none = { holders: [], windows: [] };
  const run = (name: string, steps: Array<Probe | "exit">, useHelper = true) => {
    const calls: Array<{ at: number; active: boolean; app?: string }> = [];
    const t0 = Date.now();
    const stop = noticeCalls((call) => calls.push({ at: Date.now() - t0, ...call }), undefined, useHelper ? { helper: async () => standIn(name, steps) } : {});
    return { calls, stop, t0 };
  };

  // Zoom holds the microphone for three answers (start, +10 s, +20 s), then lets go.
  const osa0 = osascriptRuns();
  const held = run("held", [zoom, zoom, zoom, none]);
  const serviceOnly = run("service", [service]);
  const older = run("older", [{ unsupported: "process-list" }]);
  // Dies when asked again, 10 s into a hold that is not yet a call.
  const dies = run("dies", [zoom, "exit"]);
  const crash = run("crash", ["exit"]);
  await sleep(70_000);
  for (const one of [held, serviceOnly, older, dies, crash]) one.stop();
  const heldAsks = asks("held").map((at) => at - held.t0);
  const on = held.calls.find((call) => call.active), off = held.calls.find((call, i) => i > 0 && !call.active && held.calls[i - 1].active);
  check("a calling app holding the microphone is a call once held 8 s (asked again every 10 s meanwhile)", on?.app === "Zoom" && on.at >= 8_000 && on.at < 12_000, { on, asks: heldAsks });
  // Let go at the fourth answer (30 s): still the same call at 40 s (inside the 15 s gap), over at 50 s, as polling every 10 s has it.
  check("let go: the call ends after the 15 s gap, then nothing more is asked", Boolean(off && off.at >= 45_000 && off.at < 55_000 && heldAsks.length === 5 && heldAsks.every((at) => at < (off?.at ?? 0) + 1_000)), { off, asks: heldAsks });
  check("a system service holding the microphone: no call, and nothing asked", serviceOnly.calls.every((call) => !call.active) && asks("service").length === 0, { calls: serviceOnly.calls, asks: asks("service").length });
  check("older macOS (no process list): falls back to asking osascript every 10 s", older.calls.length > 0 && older.calls.every((call) => !call.active), older.calls);
  check("the helper dying, at start or mid-hold: falls back to asking osascript, and no call is made up", crash.calls.length > 0 && crash.calls.every((call) => !call.active) && dies.calls.length > 0 && dies.calls.every((call) => !call.active), { crash: crash.calls, dies: dies.calls });
  // Three fallbacks for about 70 s (older and crash from the start, dies from 10 s): about 7, 7 and 6 runs.
  const ran = osascriptRuns() - osa0;
  check("fallbacks poll as before (one osascript run per fallback every 10 s)", ran >= 16 && ran <= 24, { osascriptRuns: ran });

  const none0 = osascriptRuns();
  const noHelper = run("none", [], false);
  await sleep(21_000);
  noHelper.stop();
  check("no helper given: polls osascript every 10 s, as before", osascriptRuns() - none0 >= 2 && osascriptRuns() - none0 <= 4, { osascriptRuns: osascriptRuns() - none0 });
} finally {
  for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
  rmSync(work, { recursive: true, force: true });
}
const passed = checks.every((one) => one.passed);
mkdirSync(resolve(out, ".."), { recursive: true });
writeFileSync(out, `${JSON.stringify({ ranAt: new Date().toISOString(), macOS: spawnSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).stdout.trim(), passed, checks }, null, 2)}\n`);
console.log(passed ? "passed" : "FAILED");
process.exit(passed ? 0 : 1);
