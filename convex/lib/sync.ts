/**
 * What the backend's functions need to know about two-way sync (server/sync),
 * without importing the server: the engine puts this on globalThis as it starts.
 * Unsynced (no engine, or sync off) every answer is the one for a single computer.
 */
export type SyncHandle = {
  enabled(): boolean;
  /** This computer's id in the sync group. */
  device(): string;
  /** The computer whose write last set this field of this document (or made it). */
  writerOf(id: string, field?: string): string;
  /** No longer synced: whether another computer wrote this document's file path while it was. */
  foreign(id: string): boolean;
  /** Whether a path is inside one of this computer's mirrored Perry folders. */
  mirrored(path: string): boolean;
  /** This computer's own desktop pet, as a pet device, while synced. */
  localPet(): string | null;
  primary(): boolean;
};

/** What Settings asks of the sync engine itself (server/sync/engine.ts). */
export type SyncControl = {
  /** Inside a mutation's transaction: a new pairing code, in place of any open one. */
  createPairing(): { code: string; expiresAt: number };
  cancelPairing(): void;
  pairing(): { expiresAt: number } | null;
  join(code: string): Promise<{ name: string }>;
  remove(device: string): Promise<void>;
  leave(): Promise<void>;
  setAddress(device: string, url: string): Promise<void>;
  /** Which computer is acting as main, as this one sees it, and why. */
  roleView(): { acting: string | null; me: string; settled: boolean };
  /** A reason sync stopped here that the owner should see once (removed by another computer). */
  notice(): string | null;
  schema(): string;
};

export function control(): SyncControl {
  const found = (globalThis as { __perrySyncControl?: SyncControl }).__perrySyncControl;
  if (!found) throw new Error("Perry is still starting. Try again in a moment.");
  return found;
}

/** The handle whether or not sync is on, for Settings. */
export function handle(): SyncHandle | null {
  return (globalThis as { __perrySync?: SyncHandle }).__perrySync ?? null;
}

export function sync(): SyncHandle | null {
  const handle = (globalThis as { __perrySync?: SyncHandle }).__perrySync;
  return handle?.enabled() ? handle : null;
}

/**
 * Whether a document's file at `path` is on this computer (failure-cases.md,
 * 35–37): always, unsynced; inside Perry's own folders, which are copied between
 * computers; elsewhere, only when this computer wrote that path. A path from
 * another computer is never read here, even after this one stops syncing: the
 * same path could be another file.
 */
export function fileHere(id: string, path: string, field = "localPath"): boolean {
  const found = handle();
  if (!found) return true;
  if (found.mirrored(path)) return true;
  if (!found.enabled()) return !found.foreign(id);
  const writer = found.writerOf(id, field);
  return !writer || writer === found.device();
}

/** The computer acting as main while synced, as this one sees it; unset unsynced or when none is. */
export function mainDevice(): string | undefined {
  if (!sync()) return undefined;
  try { return control().roleView().acting ?? undefined; } catch { return undefined; }
}

/** This computer's id while synced, for rows that say which computer they belong to. */
export function thisDevice(): string | undefined {
  return sync()?.device();
}
