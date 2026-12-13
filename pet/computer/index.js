import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { systemPreferences } from "electron";
import { MAC_APP } from "../look.js";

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
  const { image, error, ...result } = reply;
  if (error) throw new Error(error);
  return { result: JSON.stringify(result), image: image && "data:image/png;base64," + image };
}

/** Only a live ID from this pet's own server can become native input. Losing that ID aborts the child. */
export function computer(home, call, shoot) {
  const mac = process.platform === "darwin";
  const control = mac || (["linux", "win32"].includes(process.platform) && process.env.PERRY_EXPERIMENTAL_DESKTOP === "1");
  const namedWindow = mac ? parseInt(process.getSystemVersion(), 10) >= 14 : control;
  const flags = [];
  if (control) flags.push("--perry-desktop-control");
  if (namedWindow) flags.push("--perry-named-window");
  let current;
  function stop(id) {
    if (current && (!id || current.id === id)) current.controller.abort();
  }
  async function perform(id) {
    if (typeof id !== "string" || !id || id.length > 200) throw new Error("Invalid request.");
    stop();
    const controller = new AbortController();
    current = { id, controller };
    const signal = controller.signal;
    const deadline = setTimeout(() => controller.abort(), 29000);
    let timer;
    try {
      const request = await call("screen:claim", { id }, signal);
      if (!request || signal.aborted) return null;
      // The live subscription normally cancels immediately. Fail closed if the pet loses its server mid-action.
      const verify = async () => {
        try {
          if (await call("screen:pending", {}, AbortSignal.any([signal, AbortSignal.timeout(1200)])) !== id) return controller.abort();
          if (!signal.aborted) timer = setTimeout(verify, 300);
        } catch { controller.abort(); }
      };
      timer = setTimeout(verify, 300);
      // macOS 13 predates SCScreenshotManager. Keep Electron capture there and on non-opted-in PCs.
      if (request.action === "screenshot" && !namedWindow) {
        if (request.app) throw new Error("Named window capture is unavailable on this computer.");
        const shot = await shoot(false, true);
        signal.throwIfAborted();
        const picture = shot[request.which];
        if (!picture) throw new Error(shot.error ?? "No matching picture.");
        const { image, name, bounds, width, height, scaleFactor } = picture;
        if (control && (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) || !(bounds.width > 0 && bounds.height > 0))) {
          throw new Error("Could not locate the picture on the desktop. Use read_ui to check positions before clicking.");
        }
        return { image, result: JSON.stringify({ name, bounds, width, height, scaleFactor }) };
      }
      if (!control) throw new Error("Desktop control on this platform is experimental and turned off.");
      if (mac) {
        if (request.action === "screenshot" && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
          throw new Error("Allow " + MAC_APP + " in System Settings → Privacy & Security → Screen & System Audio Recording, then restart Perry.");
        }
        if (!["screenshot", "open_app"].includes(request.action) && !systemPreferences.isTrustedAccessibilityClient(false)) {
          throw new Error("Allow " + MAC_APP + " in System Settings → Privacy & Security → Accessibility to read controls, click, type and scroll.");
        }
        const program = await macHelper(home, signal);
        signal.throwIfAborted();
        return await native(program, [], request, signal);
      }
      if (process.platform === "linux") return await native("/usr/bin/python3", [join(folder, "linux.py")], request, signal);
      if (process.platform === "win32") return await native(join(folder, "windows", "publish", "PerryComputer.exe"), [], request, signal);
      throw new Error("Unsupported desktop.");
    } finally {
      clearTimeout(deadline);
      clearTimeout(timer);
      controller.abort();
      if (current?.controller === controller) current = null;
    }
  }
  return { flags, stop, perform };
}
