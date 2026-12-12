import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ENGINE_APPS, type EngineKind } from "../convex/lib/engines";

/**
 * Whether an engine's desktop app (Claude, ChatGPT, Cursor, ...) is on this computer, from a plain file check:
 * nothing is started and nothing is read from the app. It tells the owner "found on this Mac", since signing in
 * to the engine's CLI is then the same account. The folders are the usual ones; ENGINE_APPS names the apps.
 * Looked at again after a minute at most, as the runner probes every half minute.
 */
const TTL_MS = 60_000;
const kept = new Map<EngineKind, { at: number; app: { name: string } | undefined }>();

function roots(): string[] {
  if (process.platform === "darwin") return ["/Applications", join(homedir(), "Applications")];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return [join(local, "Programs"), local];
  }
  return [];
}

export function appOf(kind: EngineKind): { name: string } | undefined {
  const hit = kept.get(kind);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.app;
  const mac = process.platform === "darwin";
  const app = process.platform === "linux" ? undefined : ENGINE_APPS[kind]?.find((candidate) => {
    const file = mac ? candidate.mac : candidate.win;
    return file && roots().some((root) => existsSync(join(root, file)));
  });
  const found = app ? { name: app.name } : undefined;
  kept.set(kind, { at: Date.now(), app: found });
  return found;
}
