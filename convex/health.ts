import { v } from "convex/values";
import { query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isOnline, statusesOf, tooOld } from "./engines";
import { assertDashboardKey } from "./lib/auth";
import { canInstall, ENGINE_LABELS, type EngineKind } from "./lib/engines";
import { defaultEngine } from "./installation";

/**
 * What is wrong with Perry's setup right now, in the owner's words, each with the one thing that fixes it. This is
 * the doctor (scripts/doctor.ts) for what an app can see: the chat's error, the dashboard and the phone show the
 * first of them where it is noticed, and the button runs the same step Settings → Engines does. What needs the
 * owner's hands on the computer (a sign-in page, a permission) says where, as a link.
 *
 * What is not here yet: a missing model, low disk for models and the meeting audio permission (the runner does
 * not report them).
 */
export type Fix =
  /** One tap: the mutation that does it, and what it is called. */
  | { kind: "login" | "update" | "install"; runnerId: Id<"runners">; engine: EngineKind; label: string }
  /** The owner's own steps, on a page: Settings → Engines, Apps. */
  | { kind: "open"; href: string; label: string };

export type Issue = { id: string; message: string; fix: Fix };

/** Only the default engine is checked: the others are ones the owner may never use. Pure, so each case is a plain input. */
export function issuesOf(runners: Doc<"runners">[], connectors: { toolkit: string }[], engine: EngineKind | undefined): Issue[] {
  const issues: Issue[] = [];
  const live = runners.filter((runner) => !runner.revoked);
  const online = live.filter((runner) => isOnline(runner));
  if (live.length && !online.length) {
    issues.push({ id: "computer-offline", message: `${live[0]!.name} isn't answering, so Perry can't work. Open the Perry app on it.`, fix: { kind: "open", href: "/settings/devices", label: "Devices" } });
  }
  if (engine && online.length) {
    const label = ENGINE_LABELS[engine];
    const states = online.map((runner) => ({ runner, status: statusesOf(runner).find((item) => item.kind === engine) }));
    // Fine on one computer is fine: Perry sends the turn there.
    const working = states.some(({ runner, status }) => status?.installed && status.signedIn && !tooOld(runner, engine));
    if (!working) {
      const { runner, status } = states.find(({ status }) => status?.installed) ?? states[0]!;
      const where = online.length > 1 ? ` on ${runner.name}` : "";
      if (!status?.installed) {
        if (canInstall(engine, runner.platform as NodeJS.Platform | undefined)) issues.push({ id: `engine-install:${engine}`, message: `${label} isn't installed${where}, so Perry can't answer.`, fix: { kind: "install", runnerId: runner._id, engine, label: `Install ${label}` } });
        else issues.push({ id: `engine-install:${engine}`, message: `${label} isn't installed${where}, so Perry can't answer.`, fix: { kind: "open", href: "/settings/engines", label: "Engines" } });
      } else if (tooOld(runner, engine)) {
        issues.push({ id: `engine-old:${engine}`, message: `${label}${where} is too old for Perry.`, fix: { kind: "update", runnerId: runner._id, engine, label: `Update ${label}` } });
      } else {
        issues.push({ id: `engine-signin:${engine}`, message: `${label}${where} is signed out, so Perry can't answer.`, fix: { kind: "login", runnerId: runner._id, engine, label: `Sign in to ${label}` } });
      }
    }
  }
  for (const toolkit of [...new Set(connectors.map((item) => item.toolkit))]) {
    issues.push({ id: `connector:${toolkit}`, message: `The ${toolkit} connection expired, so Perry can't use it.`, fix: { kind: "open", href: "/apps", label: "Reconnect" } });
  }
  return issues;
}

/** The issues, most blocking first. Empty while all is well, and the page shows nothing. */
export const issues = query({
  args: { key: v.string() },
  handler: async (ctx: QueryCtx, args): Promise<Issue[]> => {
    assertDashboardKey(args.key);
    const runners = await ctx.db.query("runners").order("desc").take(20);
    const expired = await ctx.db.query("connectorHealth").take(100);
    return issuesOf(runners, expired.filter((row) => row.authExpiredAt !== undefined), await defaultEngine(ctx));
  },
});
