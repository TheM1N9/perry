import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { frame } from "./frame.js";
import { globalShortcut, nativeImage, systemPreferences } from "electron";
import { desktopRunner } from "./runner.js";
import { drawHint } from "./overlay.js";
import { controlPanel } from "./panel.js";
import { MAC_APP } from "../look.js";
import { showCountdown } from "./countdown.js";

const run = promisify(execFile);
const folder = dirname(fileURLToPath(import.meta.url)).replace(/app\.asar([/\\])/, "app.asar.unpacked$1");

// Release builds contain the signed executable. Source installs build a private copy once per source change.
async function macHelper(home, signal) {
  const binary = join(folder, "perry-computer");
  if (await access(binary).then(() => true, () => false)) return binary;
  const source = join(folder, "Mac.swift");
  const digest = createHash("sha256").update(await readFile(source)).digest("hex");
  const cache = join(home, "computer");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const path = join(cache, digest);
  if (await access(path).then(() => true, () => false)) return path;
  const temp = path + "." + randomUUID();
  try {
    await run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", source, "-o", temp], { signal, timeout: 20000 });
    await rename(temp, path);
  } catch (error) {
    signal.throwIfAborted();
    if (error.killed) throw new Error("Building the desktop helper took too long. Try again.");
    if (error.code === "ENOENT" || /unable to find utility|install requested|developer path/i.test(error.stderr ?? "")) {
      throw new Error("Building the desktop helper needs Xcode Command Line Tools. Install them or use the Perry desktop app.");
    }
    throw new Error("Could not build the desktop helper. Check disk space and the installed Swift tools.");
  } finally { await rm(temp, { force: true }); }
  return path;
}

async function native(command, args, request, signal) {
  const task = run(command, args, { signal, windowsHide: true, maxBuffer: 40 * 1024 * 1024, timeout: 15000 });
  const pipe = task.child.stdin;
  const closed = () => { /* Stop can close the pipe before the write. */ };
  pipe?.on("error", closed);
  let reply;
  try {
    pipe?.end(JSON.stringify(request));
    const { stdout } = await task;
    reply = JSON.parse(stdout);
  } catch {
    signal.throwIfAborted();
    // Neither stderr nor partial JSON (which can contain screen text) belongs in Activity or chat.
    throw new Error("The desktop helper did not answer. Check the result before retrying.");
  } finally {
    pipe?.off("error", closed);
  }
  const { image, jpeg, error, ...result } = reply;
  if (error) throw new Error(error);
  // Older servers only accept PNG uploads. The claim advertises JPEG support.
  if (image && !request.jpeg) {
    const png = jpeg ? nativeImage.createFromBuffer(Buffer.from(image, "base64")).toPNG().toString("base64") : image;
    return { result: JSON.stringify(result), image: "data:image/png;base64," + png };
  }
  if (image && !jpeg) return frame(result, request.region, nativeImage.createFromBuffer(Buffer.from(image, "base64")));
  return { result: JSON.stringify(result), image: image && "data:image/jpeg;base64," + image };
}

// The child sends readiness, activity, Escape or a local target hit/miss.
// An unexpected exit must close the gate, including between tool calls.
function observe(program, args, signal, input, lost, target) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args, target ? "--point" : "--watch"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let ready = false, closed = false;
    const timer = setTimeout(close, 5000);
    function receive(bytes) {
      for (const byte of bytes) {
        if (closed) return;
        if (target && byte === "W") {
          reject(new Error("Bring the requested window to the front and check the target again."));
          return close();
        }
        if (byte === "R") { ready = true; clearTimeout(timer); resolve(); }
        else if (target && (byte === "C" || byte === "X")) input(byte === "C" ? "hit" : "miss");
        else if (byte === "M") input("movement");
        else if (byte === "E" || byte === "I") input(byte === "E" ? "escape" : "input");
        else return close();
      }
    }
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", close);
      child.stdin.off("error", close);
      child.stdout.off("data", receive);
      child.off("close", close);
      child.off("error", close);
      child.kill();
      if (!ready && signal.aborted) reject(signal.reason);
      else if (!ready) reject(new Error(process.platform === "darwin"
        ? "Check Accessibility and Input Monitoring for " + MAC_APP + " in System Settings → Privacy & Security. Add the app with + if missing, then restart Perry."
        : "Could not watch for owner input. Check the desktop helper and input permissions."));
      else if (!signal.aborted) lost();
    }
    signal.addEventListener("abort", close, { once: true });
    child.once("error", close);
    child.once("close", close);
    child.stdout.setEncoding("ascii").on("data", receive);
    // Only send the app and target rectangle. Keep stdin open until abort.
    if (target) {
      child.stdin.on("error", close);
      child.stdin.write(JSON.stringify(target) + "\n");
    }
  });
}

export function computer(home, call, shoot, parent) {
  const mac = process.platform === "darwin";
  const control = mac || (["linux", "win32"].includes(process.platform) && process.env.PERRY_EXPERIMENTAL_DESKTOP === "1");
  const namedWindow = mac ? parseInt(process.getSystemVersion(), 10) >= 14 : control;
  const wayland = process.platform === "linux" && (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === "wayland");
  const flags = [];
  if (control && !wayland) flags.push("--perry-point");
  if (control) flags.push("--perry-desktop-control");
  if (namedWindow) flags.push("--perry-named-window");
  async function helper(signal) {
    if (!control) throw new Error("Desktop control on this platform is experimental and turned off.");
    if (mac) return [await macHelper(home, signal), []];
    if (process.platform === "linux") return ["/usr/bin/python3", [join(folder, "linux.py")]];
    return [join(folder, "windows", "publish", "PerryComputer.exe"), []];
  }

  async function watch(signal, input, lost, target) {
    if (mac && !systemPreferences.isTrustedAccessibilityClient(false)) {
      throw new Error("Allow " + MAC_APP + " in System Settings → Privacy & Security → Accessibility to control apps.");
    }
    if (wayland) {
      if (target) throw new Error("Wayland does not expose owner clicks.");
      // Wayland does not expose other apps' input. Some compositors allow a temporary accelerator.
      if (globalShortcut.register("Escape", () => input("escape"))) {
        signal.addEventListener("abort", () => globalShortcut.unregister("Escape"), { once: true });
      }
      return;
    }
    const [program, args] = await helper(signal);
    return observe(program, args, signal, input, lost, target);
  }

  async function dispatch(request, signal) {
    // macOS 13 predates SCScreenshotManager. Keep Electron capture there and on non-opted-in PCs.
    if (request.action === "screenshot" && !namedWindow) {
      if (request.app) throw new Error("Named window capture is unavailable on this computer.");
      const shot = await shoot(false, true, request);
      signal.throwIfAborted();
      const picture = shot[request.which];
      if (!picture) throw new Error(shot.error ?? "No matching picture.");
      const { image, name, bounds } = picture;
      if (control && (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || !(bounds.width > 0 && bounds.height > 0))) {
        throw new Error("Could not locate the picture on the desktop. Use read_ui to check positions before clicking.");
      }
      if (!request.jpeg) return { image, result: JSON.stringify({ name, bounds, width: picture.width, height: picture.height }) };
      return frame({ name, bounds }, request.region, nativeImage.createFromDataURL(image));
    }
    if (mac && request.action === "screenshot" && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      throw new Error("Allow " + MAC_APP + " in System Settings → Privacy & Security → Screen & System Audio Recording, then restart Perry.");
    }
    if (mac && request.action !== "screenshot" && !systemPreferences.isTrustedAccessibilityClient(false)) {
      throw new Error("Allow " + MAC_APP + " in System Settings → Privacy & Security → Accessibility to read controls and operate apps.");
    }
    const [program, args] = await helper(signal);
    signal.throwIfAborted();
    return native(program, args, request, signal);
  }
  return { flags, ...desktopRunner({ call, showCountdown, dispatch, watch, draw: drawHint, panel: (...args) => controlPanel(parent(), ...args) }) };
}
