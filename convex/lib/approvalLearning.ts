import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

// Only these constructors define what a learned rule can authorize. Never
// replay a manual prefix, a tool's display title or a page's button label.
export const vLearnable = v.object({ action: v.string(), where: v.string() });
type Scope = NonNullable<Doc<"approvals">["learnable"]>;

export function shellScope(command: string, folder: string): Scope | undefined {
  if (folder.length > 512 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(folder) || !folder.includes("/") || folder === "/") return;
  // Accept only literal commands, including Codex's quoted shell invocation.
  // In particular, no remote URLs, options, deletion refspecs or expansion.
  const wrapped = /^\/(?:usr\/)?bin\/(?:ba|z)?sh -l?c (["'])([^"'\r\n]+)\1$/.exec(command);
  const line = (wrapped?.[2] ?? command).replace(/[ \t]+/g, " ").replace(/^ | $/g, "");
  if (/^git push(?: origin(?: [a-zA-Z0-9_][a-zA-Z0-9_./-]*)?)?$/.test(line)) return { action: "git push", where: folder };
  if (/^git (?:status(?: --short)?|diff(?: --stat)?|log(?: --oneline)?|fetch(?: origin)?)$/.test(line)) {
    return { action: line.split(" ", 2).join(" "), where: folder };
  }
}

/** Input comes from Composio's verified tool and account, before provider dispatch. */
export function connectorScope(toolkit: string, account: string, slug: string, args: Record<string, unknown>): Scope | undefined {
  if (toolkit !== "gmail" || (args.user_id !== undefined && args.user_id !== "me") || !/^[a-zA-Z0-9_-]{1,200}$/.test(account)) return;
  if (slug === "GMAIL_CREATE_LABEL" || slug === "GMAIL_MARK_AS_READ") return { action: slug, where: account };
  // A single plain address, no CC, BCC, alternate user, attachments or raw headers.
  // Count sends only after confirmed delivery to the provider (finishConnected).
  if (slug !== "GMAIL_SEND_EMAIL" || Object.keys(args).some(key => !["recipient_email", "subject", "body"].includes(key))) return;
  const { recipient_email: to, subject, body } = args;
  if (typeof to !== "string" || to.length > 254 || !/^[a-zA-Z0-9_+.-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(to)
    || typeof subject !== "string" || /[\r\n]/.test(subject) || typeof body !== "string") return;
  return { action: `${slug} to ${to}`, where: account };
}

export async function learnedRule(ctx: MutationCtx, runnerId: Id<"runners">, scope?: Scope) {
  if (!scope) return;
  const rule = await ctx.db.query("approvalRules").withIndex("by_scope", q =>
    q.eq("runnerId", runnerId).eq("learnable.action", scope.action).eq("learnable.where", scope.where)).first();
  if (!rule) return;
  const decidedAt = Date.now();
  await ctx.db.patch(rule._id, { uses: rule.uses + 1, lastUsedAt: decidedAt });
  return { status: "auto" as const, decidedBy: "rule" as const, ruleId: rule._id, decidedAt };
}

const THRESHOLD = 12;
const LIMIT = 256;
const RETAIN_MS = 180 * 86_400_000;

/** Called only on the first human answer. A denial or manual rule withdraws even a live offer. */
export async function recordDecision(ctx: MutationCtx, row: Doc<"approvals">, approved: boolean, manual = false) {
  const { runnerId, learnable } = row;
  if (!learnable) return;
  const previous = await ctx.db.query("approvalCounts").withIndex("by_scope", q =>
    q.eq("runnerId", runnerId).eq("learnable.action", learnable.action).eq("learnable.where", learnable.where)).first();
  const updatedAt = Date.now();
  const approvals = Math.min(65535, (previous?.approvals ?? 0) + Number(approved));
  const denials = Math.min(65535, (previous?.denials ?? 0) + Number(!approved));
  const state = manual || denials || previous?.state === "closed" ? "closed" : approvals >= THRESHOLD ? "offered" : "counting";
  const data = { approvals, denials, updatedAt, state } as const;
  if (previous) await ctx.db.patch(previous._id, data);
  else {
    // A flood of novel scopes must not displace recent declines. Stop learning
    // new ones if all slots are protected. Rules have their own lifetime.
    const rows = await ctx.db.query("approvalCounts").withIndex("by_updated").take(LIMIT);
    if (rows.length === LIMIT) {
      const oldest = rows.find(item => item.state === "counting" || item.updatedAt < updatedAt - RETAIN_MS);
      if (!oldest) return;
      await ctx.db.delete(oldest._id);
    }
    await ctx.db.insert("approvalCounts", { runnerId, learnable, ...data });
  }
  return approvals;
}
