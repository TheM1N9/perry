import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { channelBase, channelFor, compareVersions } from "../../pet/desktop/version.js";
import { isPrebuilt } from "../../runner/home";

/**
 * Where Perry's git checkout stands against the branch it follows, for Perry
 * keeping himself up to date. The server asks, to offer an update
 * (convex/updates.ts); `perry run`, which does the update, asks again before
 * it stops anything (scripts/perry.ts). Only a fast-forward is ever offered:
 * a checkout with changes or commits of its own is the owner's to update.
 *
 * A release (Perry prebuilt, from the desktop app or the perry command's
 * archive) stands against the newest release on his channel instead
 * (pet/desktop/version.js): its release.json names it. There, `head` and
 * `latest.sha` are versions, and only a newer version is offered.
 */

export type Standing = {
  /** The commit the checkout is on. */
  head?: string;
  /** How many commits the branch it follows has that it does not. */
  behind: number;
  /** The newest of them. */
  latest?: { sha: string; title: string };
  /** Why no update can be offered from here, said for the owner. */
  problem?: string;
};

/** An update the dashboard asks `perry run` for, in update-request.json. */
export type UpdateRequest = { id: string; at: number; by: "owner" | "nightly"; target?: string };

/** How it went, in update-result.json, for the dashboard to show. */
export type UpdateResult = {
  id: string;
  by: "owner" | "nightly";
  at: number;
  ok: boolean;
  /** The commit Perry was on, and the one he went to (or tried to). */
  from?: string;
  to?: string;
  title?: string;
  error?: string;
  /** The end of what the update said, for when it failed. */
  log?: string;
};

/** A git command in the checkout. It never asks for a password: nobody is there to answer. */
export function git(repo: string, args: string[], timeoutMs = 30_000): Promise<{ ok: boolean; output: string; code?: number | string | null }> {
  return new Promise((resolve) => {
    execFile("git", args, {
      cwd: repo,
      timeout: timeoutMs,
      windowsHide: true,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    }, (error, stdout, stderr) => {
      const output = `${stdout ?? ""}${stderr ?? ""}`.trim();
      resolve({ ok: !error, code: error ? error.code : 0, output: output || (error?.killed ? "it took too long" : error?.message ?? "") });
    });
  });
}

/** The commit this server started on, read once: an update restarts it. */
let commit: Promise<string | null> | null = null;
export const runningCommit = () => commit ??= git(process.cwd(), ["rev-parse", "HEAD"], 5_000).then((result) => {
  if (result.ok && /^[0-9a-f]{40}$/.test(result.output)) return result.output;
  // In a checkout, git may answer next time; a release has none to ask.
  if (existsSync(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ process.cwd(), ".git"))) commit = null;
  return null;
});

/** Whether this server has everything in a commit; null when git can't say, as of one it doesn't know. */
export async function runs(other: string): Promise<boolean | null> {
  const here = await runningCommit();
  if (!here || !/^[0-9a-f]{40}$/.test(other)) return null;
  const { code } = await git(process.cwd(), ["merge-base", "--is-ancestor", other, here]);
  return code === 0 ? true : code === 1 ? false : null;
}

const firstLine = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";

/** The release at `repo`'s version, from its perry-artifact.json, or null. */
export function releaseVersion(repo: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ repo, "perry-artifact.json"), "utf8")) as { version?: unknown };
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

/** Where his channel's files are, for the release at `repo`: PERRY_RELEASES and PERRY_CHANNEL (his settings) choose. */
export function releaseFeed(repo: string, env: NodeJS.ProcessEnv = process.env): { version: string | null; channel: string; base: string } {
  const version = releaseVersion(repo);
  const channel = channelFor(version, env.PERRY_CHANNEL?.trim());
  return { version, channel, base: channelBase(channel, env.PERRY_RELEASES?.trim()) };
}

/** What the newest release on a channel says of itself (release.json). */
export type ReleaseInfo = { version: string; commit?: string; channel?: string };

/** Where the release at `repo` stands against the newest on his channel. Never throws. */
export async function releaseStanding(repo: string, { env = process.env }: { env?: NodeJS.ProcessEnv } = {}): Promise<Standing> {
  const { version, base } = releaseFeed(repo, env);
  if (!version) return { behind: 0, problem: "This copy of Perry doesn't say which version it is, so it can't update itself." };
  const here = { head: version };
  let newest: ReleaseInfo;
  try {
    const response = await fetch(`${base}/release.json`, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) return { ...here, behind: 0, problem: `Couldn't check for updates: ${base}/release.json answered ${response.status}` };
    newest = await response.json() as ReleaseInfo;
  } catch (error) {
    return { ...here, behind: 0, problem: `Couldn't check for updates: ${error instanceof Error ? error.message : String(error)}` };
  }
  const order = compareVersions(newest?.version, version);
  if (order === null) return { ...here, behind: 0, problem: `Couldn't check for updates: the newest release names no version Perry can compare (${String(newest?.version).slice(0, 60)})` };
  // Only forward: a release older than this one (another channel's, or one taken down) is never offered.
  return order > 0 ? { ...here, behind: 1, latest: { sha: newest.version, title: `Perry ${newest.version}` } } : { ...here, behind: 0 };
}

/** Where the checkout (or release) at `repo` stands; with fetch, after asking its remote for what is new. Never throws. */
export async function standing(repo: string, { fetch = true, env = process.env }: { fetch?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<Standing> {
  if (isPrebuilt(repo) && !existsSync(join(repo, ".git"))) return releaseStanding(repo, { env });
  if (!existsSync(join(repo, ".git"))) return { behind: 0, problem: "This copy of Perry isn't a git checkout, so it can't update itself." };
  const head = await git(repo, ["rev-parse", "HEAD"]);
  if (!head.ok) return { behind: 0, problem: `git isn't working here: ${firstLine(head.output)}` };
  const here = { head: head.output };
  if (!(await git(repo, ["rev-parse", "--abbrev-ref", "@{upstream}"])).ok) {
    return { ...here, behind: 0, problem: "This copy of Perry isn't following a branch, so there's nothing to update from." };
  }
  if (fetch) {
    const fetched = await git(repo, ["fetch", "--quiet"], 90_000);
    if (!fetched.ok) return { ...here, behind: 0, problem: `Couldn't check for updates: ${firstLine(fetched.output)}` };
  }
  const counts = await git(repo, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
  const [ahead, behind] = counts.output.split(/\s+/).map(Number);
  if (!counts.ok || !Number.isInteger(ahead) || !Number.isInteger(behind)) return { ...here, behind: 0, problem: `Couldn't compare with the latest: ${firstLine(counts.output)}` };
  if (!behind) return { ...here, behind: 0 };
  const newest = await git(repo, ["log", "-1", "--no-decorate", "--format=%H %s", "@{upstream}"]);
  const [sha, ...title] = newest.output.split(" ");
  const found = { ...here, behind, latest: { sha, title: title.join(" ") } };
  // Moving to the latest would mean merging, or touching what the owner changed: that is theirs to do.
  if (ahead) return { ...found, problem: "This copy of Perry has commits of its own, so he won't update it himself. Pull the latest with git." };
  const changed = await git(repo, ["status", "--porcelain", "--untracked-files=no"]);
  if (!changed.ok || changed.output) return { ...found, problem: "This copy of Perry has changes that aren't committed, so he won't update it himself. Commit or stash them first." };
  return found;
}
