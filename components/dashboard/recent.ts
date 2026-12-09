"use client";

/*
 * Where the owner went last in this browser, newest first, for the palette's Recent group (recognition over
 * recall): addresses only, never titles, so nothing private sits in storage that the page would not show anyway.
 * Kept in localStorage, capped, and read only when the palette opens.
 */

const STORAGE = "perry.recent";
const LIMIT = 12;

/** Addresses worth going back to: a chat, a page, a project, a meeting, a screen. Not the new-chat page or the root. */
const WORTH = /^\/(chat\/[^/]+|brain\/[^/]+|projects\/[^/]+|meetings\/[^/]+|live\/[^/]+|board|todos|library|meetings|live|brain|apps\/[^/]+|settings\/[^/]+)$/;

export function readRecent(): string[] {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, LIMIT) : [];
  } catch {
    // Storage blocked or unreadable: no recents, the palette still works.
    return [];
  }
}

/** Note a visit. Called on each navigation; cheap, and a no-op for addresses not worth listing. */
export function noteVisit(path: string) {
  if (!WORTH.test(path)) return;
  try {
    const next = [path, ...readRecent().filter((item) => item !== path)].slice(0, LIMIT);
    window.localStorage.setItem(STORAGE, JSON.stringify(next));
  } catch {
    // Storage blocked or full: recents are a convenience, nothing else depends on them.
  }
}

/** Forget an address, when what it pointed at was deleted. */
export function forgetVisit(path: string) {
  try {
    window.localStorage.setItem(STORAGE, JSON.stringify(readRecent().filter((item) => item !== path)));
  } catch {
    // Storage blocked: nothing was kept to forget.
  }
}
