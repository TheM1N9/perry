import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { editedLines, editProposal } from "./compaction";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { learnedRule, recordDecision, shellScope, vLearnable } from "./lib/approvalLearning";
import { assertDashboardKey } from "./lib/auth";
import { deciderOf, sameDecider, whereAnswered } from "./lib/idempotency";
import { answerCallback, chunkMessage, editButtons, sendButtons, sendMessage, type Buttons } from "./lib/telegram";
import { escapeHtml } from "./lib/telegramFormat";
import { authenticate, policyOf, type Policy } from "./runner";
import { targetOf, type Target } from "./channels";
import { presenceOf } from "./todos";
import { readPersona } from "./persona";
import { posix, win32 } from "node:path";
import { pausedAt } from "./pause";
import { touchActivity } from "./liveActivity";
import { handle } from "./lib/sync";
import { cappedAccess, formatRun, timezoneOf } from "./jobs";
import { ACCESS_LABELS } from "./lib/commands";

/**
 * Approvals for what a runner is asked to do on the owner's machine: a command
 * or file change Codex wants, or a command or write the runner was sent.
 *
 * The runner refuses its hard deny list itself, then records each request
 * here, and this decides in order: a rule the owner saved with "Always allow"
 * runs it; a runner trusted with policy "trust" runs it; with "review" the
 * runner's Codex reviewer looks first and clears what is routine; everything
 * else waits for the owner. The owner is asked in the runner's terminal and
 * the dashboard, and on Telegram or WhatsApp when the conversation it came
 * from speaks there (channels.ts), and whichever answers first wins. One from a
 * web chat or a job reporting to one goes to the owner's messaging app too
 * once they are away from the computer (escalate). A
 * request nobody answers expires, as declined, after APPROVAL_TTL_MS. Every
 * request is recorded, so there is a record of what ran and who allowed it.
 */
export const APPROVAL_TTL_MS = 10 * 60_000;
/** A change to Brain the owner is asked about waits for them: a month, not minutes (compaction.ts). */
export const BRAIN_TTL_MS = 30 * 86_400_000;
const ttlOf = (row: Pick<Doc<"approvals">, "kind">) => (row.kind === "brain" ? BRAIN_TTL_MS : APPROVAL_TTL_MS);
/** With no pet to say whether the owner is at the computer, how long a web request waits before it goes to the phone too. */
export const ESCALATE_MS = 2 * 60_000;

const vKind = v.union(v.literal("command"), v.literal("file"), v.literal("write"), v.literal("tool"), v.literal("permission"));
type Kind = "command" | "file" | "write" | "tool" | "permission";
type Person = "terminal" | "dashboard" | "phone" | "desktop" | "telegram" | "whatsapp" | "timeout";

// --- Rules ---------------------------------------------------------------

/** Compare paths the way the owner's filesystem does: Windows ignores case and slash direction. */
function normalPath(path: string): string | null {
  if (!path || path.includes("\0")) return null;
  const slashed = path.replace(/\\/g, "/");
  const windows = /^[a-z]:\//i.test(slashed) || /^\/\/[^/]+\/[^/]+(?:\/|$)/.test(slashed);
  if (windows) {
    if (slashed.startsWith("//?/") || slashed.startsWith("//./")) return null;
    // Win32 aliases trailing dots/spaces; do not guess at ambiguous components or device paths.
    if (slashed.split("/").some(part => part !== "." && part !== ".." && /[. ]$/.test(part))) return null;
    return win32.normalize(path).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  }
  return posix.isAbsolute(path) ? posix.normalize(path).replace(/\/+$/, "") || "/" : null;
}

function inside(path: string, folder: string): boolean {
  const child = normalPath(path);
  const parent = normalPath(folder);
  return child !== null && parent !== null && (child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`));
}

/**
 * The command inside a shell wrapper. Codex on Windows asks about
 * `"...\powershell.exe" -Command "git status"`, and a prefix rule is about
 * the `git status` part.
 */
function innerCommand(command: string): string {
  const trimmed = command.trim();
  const inner = /^(?:"[^"]*(?:powershell|pwsh)(?:\.exe)?"|\S*(?:powershell|pwsh)(?:\.exe)?)\s+(?:-\w+\s+)*?-Command\s+([\s\S]+)$/i.exec(trimmed)?.[1]
    ?? /^(?:"[^"]*cmd(?:\.exe)?"|\S*cmd(?:\.exe)?)\s+(?:\/\w\s+)*?\/c\s+([\s\S]+)$/i.exec(trimmed)?.[1]
    ?? /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(trimmed)?.[1];
  if (!inner) return trimmed;
  const quoted = /^(["'])([\s\S]*)\1$/.exec(inner.trim());
  return quoted ? quoted[2] : inner.trim();
}

/** Anything that would chain a second command onto an allowed prefix. */
const CHAINED = /[;&|`<>\r\n]|\$\(/;

function startsWithCommand(command: string, prefix: string): boolean {
  const inner = innerCommand(command);
  if (inner !== prefix && !inner.startsWith(`${prefix} `)) return false;
  // "git status" must not also allow "git status; Remove-Item -Recurse ~".
  return !CHAINED.test(inner.slice(prefix.length));
}

/**
 * Codex proposes a command prefix it considers safe to allow from now on
 * (`proposedExecpolicyAmendment`). It becomes the rule only when it really is
 * a prefix of what is being asked; otherwise the rule is the exact command.
 */
function suggestedPrefix(command: string, amendment?: string[]): string | undefined {
  const prefix = amendment?.join(" ").trim();
  if (!prefix || CHAINED.test(prefix)) return undefined;
  const inner = innerCommand(command);
  return inner !== prefix && startsWithCommand(command, prefix) ? prefix : undefined;
}

/** The deepest folder holding every path, unless that is a drive or home-sized root that allows too much. */
function commonFolder(paths: string[]): string | undefined {
  const normalized = paths.map(normalPath);
  if (normalized.some(path => path === null)) return undefined;
  const windows = /^[a-z]:[\\/]/i.test(paths[0] ?? "");
  const same = (a: string, b: string) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  const folders = (normalized as string[]).map(path => path.split("/").slice(0, -1));
  let shared = folders[0] ?? [];
  for (const parts of folders.slice(1)) {
    let i = 0;
    while (i < shared.length && i < parts.length && same(shared[i], parts[i])) i++;
    shared = shared.slice(0, i);
  }
  // C:/Users/me is three parts, and so is /home/me with its empty root.
  if (shared.length < 3) return undefined;
  // //server/share is the network equivalent of a drive root.
  if (normalized[0]?.startsWith("//") && shared.length <= 4) return undefined;
  const folder = shared.join("/");
  return windows ? folder.replace(/\//g, "\\") : folder;
}

type Request = { kind: Kind; title: string; cwd?: string; paths?: string[]; cwdVerified?: boolean; pathsVerified?: boolean };

function alwaysAllowFor(request: Request, amendment?: string[]): Doc<"approvals">["alwaysAllow"] {
  if (request.kind === "tool" || request.kind === "permission") return undefined;
  if (request.kind === "command") {
    if (request.cwd && !request.cwdVerified) return undefined;
    if (request.title.length > 4000) return undefined;
    const prefix = suggestedPrefix(request.title, amendment);
    return prefix ? { command: prefix, prefix: true } : { command: request.title };
  }
  const folder = request.pathsVerified && request.paths?.length ? commonFolder(request.paths) : undefined;
  return folder ? { pathPrefix: folder } : undefined;
}

function ruleMatches(rule: Doc<"approvalRules">, request: Request): boolean {
  if (rule.paused) return false;
  if (request.kind === "tool" || request.kind === "permission") return false;
  if (request.kind === "command") {
    if (rule.kind !== "command" || !rule.command) return false;
    if (rule.cwd && !(request.cwdVerified && request.cwd && inside(request.cwd, rule.cwd))) return false;
    return rule.prefix ? startsWithCommand(request.title, rule.command) : request.title === rule.command;
  }
  const folder = rule.pathPrefix;
  return rule.kind === "file" && Boolean(folder) && request.pathsVerified === true && Boolean(request.paths?.length)
    && request.paths!.every((path) => inside(path, folder!));
}

/** What a rule allows, in words, for the dashboard and the Telegram prompt. */
function describeRule(rule: { command?: string; prefix?: boolean; pathPrefix?: string }, cwd?: string): string {
  if (rule.pathPrefix) return `file changes under ${rule.pathPrefix}`;
  const where = cwd ? ` in ${cwd}` : "";
  return rule.prefix ? `commands starting with "${rule.command}"${where}` : `this exact command${where}`;
}

// --- Runner side ---------------------------------------------------------

export const request = mutation({
  args: {
    token: v.string(),
    kind: vKind,
    title: v.string(),
    detail: v.optional(v.string()),
    cwd: v.optional(v.string()),
    paths: v.optional(v.array(v.string())),
    cwdVerified: v.optional(v.boolean()),
    pathsVerified: v.optional(v.boolean()),
    /** Codex's proposed exec-policy amendment: a command prefix it would allow from now on. */
    amendment: v.optional(v.array(v.string())),
    conversationId: v.optional(v.id("conversations")),
    turnId: v.optional(v.id("codexTurns")),
  },
  returns: v.object({
    id: v.id("approvals"),
    next: v.union(v.literal("run"), v.literal("review"), v.literal("ask")),
  }),
  handler: async (ctx, args): Promise<{ id: Id<"approvals">; next: "run" | "review" | "ask" }> => {
    const runner = await authenticate(ctx, args.token);
    const now = Date.now();
    if (args.title.length > 64_000 || (args.detail?.length ?? 0) > 64_000 || (args.paths?.length ?? 0) > 500) throw new Error("Split this request into smaller operations.");
    if (args.conversationId && !args.turnId) throw new Error("A computer approval must name its active turn. Update the runner.");
    const turn = args.turnId ? await ctx.db.get(args.turnId) : null;
    if (args.turnId && (!turn || turn.runnerId !== runner._id || turn.conversationId !== args.conversationId || turn.status !== "running" || turn.stopRequested || turn.stopped)) throw new Error("This turn has ended or was stopped.");
    const chat = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    if (args.kind === "permission" && (!args.detail || args.detail.length > 800 && chat?.access !== "full")) throw new Error("The complete computer permission scope must fit in the approval details.");
    const request: Request = { kind: args.kind, title: args.title, cwd: args.cwd, paths: args.paths, cwdVerified: args.cwdVerified, pathsVerified: args.pathsVerified };
    // ownerTasks is present only on actual owner turns, including when empty.
    // Codex supplies the command and its own cwd. Claude supplies the session
    // folder even after cd, and ACP may send just a display title.
    const folder = args.kind === "command" && args.cwdVerified && args.cwd
      && turn?.engine === "codex" && turn.ownerTasks && turn.outsideAt === undefined ? normalPath(args.cwd) : null;
    const learnable = folder ? shellScope(args.title, folder) : undefined;
    const row = {
      learnable,
      runnerId: runner._id,
      conversationId: args.conversationId,
      turnId: args.turnId,
      kind: args.kind,
      title: args.title,
      detail: args.detail,
      cwd: args.cwd,
      paths: args.paths,
      alwaysAllow: alwaysAllowFor(request, args.amendment),
      createdAt: now,
    };

    // Full access is the owner's standing authorization for this live turn.
    // Neither permission grants nor tool confirmations use command/file rules.
    if (args.kind === "tool" || args.kind === "permission") {
      if (!chat || chat.contactId) throw new Error("Tool confirmations require an owner's chat.");
      if (chat.access === "full") {
        const id = await ctx.db.insert("approvals", { ...row, status: "auto", decidedBy: "trust", decidedAt: now });
        return { id, next: "run" };
      }
      const id = await ctx.db.insert("approvals", { ...row, status: "pending" });
      await ask(ctx, id);
      return { id, next: "ask" };
    }

    // The owner already said "always" to this.
    const rules = await ctx.db.query("approvalRules").withIndex("by_scope", q => q.eq("runnerId", runner._id).eq("learnable.action", undefined)).collect();
    const rule = rules.find((candidate) => ruleMatches(candidate, request));
    if (rule) {
      await ctx.db.patch(rule._id, { uses: rule.uses + 1, lastUsedAt: now });
      const id = await ctx.db.insert("approvals", { ...row, status: "auto", decidedBy: "rule", ruleId: rule._id, decidedAt: now });
      return { id, next: "run" };
    }

    const grant = await learnedRule(ctx, runner._id, learnable);
    if (grant) {
      const id = await ctx.db.insert("approvals", { ...row, ...grant });
      return { id, next: "run" };
    }

    // The chat's access decides (lib/commands.ts): Ask asks, Auto has Codex review first, Full access runs.
    // Only a request from no chat, sent to the runner itself, follows the computer's own policy.
    const access = chat ? chat.access ?? "supervised" : null;
    const policy: Policy = access === "full" ? "trust" : access === "auto" ? "review" : access === "supervised" ? "ask" : policyOf(runner);
    if (policy === "trust") {
      const id = await ctx.db.insert("approvals", { ...row, status: "auto", decidedBy: "trust", decidedAt: now });
      return { id, next: "run" };
    }
    if (policy === "review") {
      const id = await ctx.db.insert("approvals", { ...row, status: "reviewing" });
      return { id, next: "review" };
    }
    const id = await ctx.db.insert("approvals", { ...row, status: "pending" });
    await ask(ctx, id);
    return { id, next: "ask" };
  },
});

/**
 * The reviewer's verdict. Clear runs it; caution, and any failure, ask the
 * owner, with the verdict shown so they know why.
 */
export const reviewed = mutation({
  args: {
    token: v.string(),
    id: v.id("approvals"),
    verdict: v.union(v.literal("clear"), v.literal("caution"), v.literal("error")),
    reason: v.string(),
    model: v.optional(v.string()),
    ms: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const runner = await authenticate(ctx, args.token);
    const row = await ctx.db.get(args.id);
    if (row?.runnerId !== runner._id || row.status !== "reviewing" || row.kind === "tool" || row.kind === "permission" || !await activeRequest(ctx, row)) return false;
    const review = { verdict: args.verdict, reason: args.reason.slice(0, 1000), model: args.model, ms: args.ms };
    // The owner may have changed the chat's access while the reviewer looked: Full access runs it, Ask asks.
    const chat = row.conversationId ? await ctx.db.get(row.conversationId) : null;
    const access = chat ? chat.access ?? "supervised" : "auto";
    if (access === "full") {
      await ctx.db.patch(row._id, { status: "auto", decidedBy: "trust", decidedAt: Date.now(), review });
      return true;
    }
    if (args.verdict === "clear" && access === "auto") {
      await ctx.db.patch(row._id, { status: "auto", decidedBy: "reviewer", decidedAt: Date.now(), review });
      return true;
    }
    await ctx.db.patch(row._id, { status: "pending", review });
    await ask(ctx, row._id);
    return false;
  },
});

/** The runner watches its request here, to hear an answer from the dashboard or Telegram. */
export const decision = query({
  args: { token: v.string(), id: v.id("approvals") },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const row = await ctx.db.get(args.id);
    return row?.runnerId === runner._id ? await activeRequest(ctx, row) ? row.status : "expired" : null;
  },
});

/**
 * Settle a pending request, once. "Always allow" saves a rule, but only with
 * a yes. A decline suppresses suggestions. A Telegram prompt is edited to show
 * the outcome, whichever side answered.
 */
async function settleRow(ctx: MutationCtx, row: Doc<"approvals">, answer: { approved: boolean; by: Person; always?: boolean; followUp?: boolean; device?: Id<"petDevices">; name?: string }) {
  if (row.followUp && !["dashboard", "desktop", "phone", "timeout"].includes(answer.by)) return;
  // Expiring an exact step must not open a second decision as a new task.
  if ((row.followUp && answer.by === "timeout") || !await activeForOwner(ctx, row)) answer = { approved: false, by: "timeout", followUp: false };
  if (answer.approved && row.connectedAction && (answer.by === "telegram" || answer.by === "whatsapp") && (row.detail?.length ?? 0) > 800) return;
  const now = Date.now();
  const offer = answer.approved && answer.always && answer.by !== "timeout" ? row.alwaysAllow : undefined;
  if (answer.approved && row.followUp) {
    const step = row.followUp;
    if (step.kind === "schedule") {
      // Creation and the decision commit together. Never run an agent with the
      // original outside data again to reconstruct what the owner approved.
      const scheduled = await ctx.runMutation(internal.jobs.create, {
        name: step.name, prompt: step.prompt, at: new Date(step.at).toISOString(), origin: row.conversationId,
      });
      if (!scheduled.id) throw new Error(scheduled.error ?? "The job could not be scheduled.");
      const chat = row.conversationId && await ctx.db.get(row.conversationId);
      await ctx.db.patch(scheduled.id, { approvalAccess: cappedAccess(chat?.access, step.access) });
      await ctx.db.patch(row._id, { followUp: { ...step, job: scheduled.id } });
    } else {
      await ctx.scheduler.runAfter(0, internal.composio.resumeMark, { id: row._id });
    }
  }
  // An approved send only becomes evidence of a known recipient after the
  // provider succeeds. Count denials immediately, including for first sends.
  const waitForSend = answer.approved && row.learnable?.action.startsWith("GMAIL_SEND_EMAIL to ");
  const approvals = answer.by !== "timeout" && !waitForSend ? await recordDecision(ctx, row, answer.approved, Boolean(offer)) : undefined;
  const ruleId = offer
    ? await ctx.db.insert("approvalRules", {
      runnerId: row.runnerId,
      kind: row.kind === "command" ? "command" : "file",
      command: offer.command,
      prefix: offer.prefix,
      cwd: row.kind === "command" ? row.cwd : undefined,
      pathPrefix: offer.pathPrefix,
      uses: 0,
      approvals: approvals ?? 1,
      createdFrom: row._id,
      createdAt: now,
    })
    : undefined;
  await ctx.db.patch(row._id, {
    status: answer.by === "timeout" ? "expired" : answer.approved ? "approved" : "declined",
    ...(row.desktop || row.phoneInput ? { detail: undefined } : {}),
    decidedBy: answer.by,
    decidedAt: now,
    ...(answer.device ? { decidedDevice: answer.device, decidedByName: answer.name } : {}),
    ...(ruleId ? { ruleId } : {}),
  });
  if (answer.by === "timeout" && answer.followUp !== false) await ctx.runMutation(internal.taskDecisions.expiredApproval, { id: row._id });
  // A change to Brain, made or not (compaction.ts).
  if (row.kind === "brain" && row.proposalId) {
    await ctx.runMutation(internal.compaction.decided, { id: row.proposalId, approved: answer.approved && answer.by !== "timeout", ...(answer.by === "timeout" ? { expired: true } : {}) });
  }
  // Someone Perry may now talk with, or not (contacts.ts). In the same step, so nobody is found answered yet still waiting.
  if ((row.kind === "contact" || row.kind === "message") && row.contactId) {
    await ctx.runMutation(internal.contacts.decided, { contactId: row.contactId, kind: row.kind, approved: answer.approved && answer.by !== "timeout", ...(answer.by === "timeout" ? { expired: true } : {}) });
    // What the answer settles besides: allowing a message to them allows them too, and a message to someone blocked never goes.
    const settled = answer.by === "timeout" ? null : row.kind === "message" && answer.approved ? "contact" : row.kind === "contact" && !answer.approved ? "message" : null;
    if (settled) {
      for (const other of await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", "pending")).collect()) {
        if (other.kind === settled && other.contactId === row.contactId) await settleRow(ctx, other, answer);
      }
    }
  }
  if (row.telegramMessageId) await ctx.scheduler.runAfter(0, internal.approvals.showOutcomeOnTelegram, { id: row._id });
  // And that it goes on, or does not.
  if (row.conversationId) await touchActivity(ctx, row.conversationId);
  if (answer.by === "timeout") await ctx.scheduler.runAfter(0, internal.notify.appExpired, { id: row._id });
}

/**
 * A chat's access changed. Put on Full access, what it is still waiting on
 * the owner for runs now, as it would have had it been asked after; the
 * prompts on the phone are edited to say so. Ask and Auto leave the owner
 * asked: waiting on them is the strictest there is.
 */
export async function accessChanged(ctx: MutationCtx, conversationId: Id<"conversations">, access: Doc<"conversations">["access"]) {
  if (access !== "full") return;
  const pending = await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", "pending")).take(200);
  const now = Date.now();
  for (const row of pending) {
    if (row.followUp || row.phoneInput || row.connectedAction?.requiresConfirmation || row.conversationId !== conversationId || !await activeRequest(ctx, row)) continue;
    await ctx.db.patch(row._id, { status: "auto", decidedBy: "trust", decidedAt: now, ...(row.desktop ? { detail: undefined } : {}) });
    if (row.telegramMessageId) await ctx.scheduler.runAfter(0, internal.approvals.showOutcomeOnTelegram, { id: row._id });
  }
}

const answerable = (row: Doc<"approvals">) =>
  row.status === "pending" && row.createdAt >= Date.now() - ttlOf(row);

function sameProducer(turn: Doc<"codexTurns">, row: Pick<Doc<"approvals">, "runnerId" | "conversationId">) {
  return !turn.stopRequested && !turn.stopped && turn.runnerId === row.runnerId && turn.conversationId === row.conversationId;
}

async function activeRequest(ctx: QueryCtx, row: Pick<Doc<"approvals">, "turnId" | "runnerId" | "conversationId" | "kind">): Promise<boolean> {
  if (!row.turnId) return !row.conversationId || ["brain", "contact", "message"].includes(row.kind);
  const turn = await ctx.db.get(row.turnId);
  return turn?.status === "running" && sameProducer(turn, row);
}

/** Only a prepared owner decision may outlive the active runner request. */
async function activeForOwner(ctx: QueryCtx, row: Doc<"approvals">): Promise<boolean> {
  const step = row.followUp;
  if (!step) return activeRequest(ctx, row);
  const turn = row.turnId && await ctx.db.get(row.turnId);
  if (!turn?.ownerTasks || !sameProducer(turn, row) || !["running", "done"].includes(turn.status)
    || step.executor !== (handle()?.device() ?? "") || await pausedAt(ctx)) return false;
  const runner = await ctx.db.get(row.runnerId);
  const chat = await ctx.db.get(turn.conversationId);
  if (!runner || runner.revoked || !chat || chat.contactId || chat.taskId || chat.jobId) return false;
  return step.kind === "schedule" ? step.at > Date.now() && step.zone === await timezoneOf(ctx)
    : !!turn.readPlan && turn.readPlan.until > Date.now() && turn.readPlan.executor === step.executor;
}

/** Every owner attention surface uses the same deadline and exact live producer. */
export async function isPendingForOwner(ctx: QueryCtx, row: Doc<"approvals">): Promise<boolean> {
  return answerable(row) && await activeForOwner(ctx, row);
}

/** The runner records an answer given in its terminal, or a timeout. */
export const settle = mutation({
  args: {
    token: v.string(),
    id: v.id("approvals"),
    approved: v.boolean(),
    by: v.union(v.literal("terminal"), v.literal("timeout")),
    always: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const row = await ctx.db.get(args.id);
    // A timeout settles a request even at the very end of its life.
    if (row?.runnerId !== runner._id || row.status !== "pending" || row.desktop) return null;
    await settleRow(ctx, row, !answerable(row) ? { approved: false, by: "timeout" } : { approved: args.approved, by: args.by, always: args.always });
    return null;
  },
});

/** A one-off job is a new instruction even in Full access. After an outside
 * read, let only an explicit decision create it. A retry observes the same
 * decision, including after a steer, a finished reply or a restart. */
export const planSchedule = internalMutation({
  args: { turnId: v.id("codexTurns"), name: v.string(), at: v.string(), prompt: v.string() },
  handler: async (ctx, args): Promise<{
    id?: Id<"jobs">; nextRun?: string; state?: string; error?: string; message?: string;
  } | null> => {
    const turn = await ctx.db.get(args.turnId);
    if (!turn?.ownerTasks || !turn.runnerId) return null;
    if (turn.readPlan) return { state: "scope_changed", error: "This request only covers the selected Gmail messages. No job was created." };
    const { runnerId, conversationId } = turn;
    const chat = await ctx.db.get(conversationId);
    const runner = await ctx.db.get(runnerId);
    if (!chat || chat.contactId || chat.jobId || chat.taskId || !runner || runner.revoked ||
      turn.status !== "running" || turn.stopped || turn.stopRequested || await pausedAt(ctx)) return { state: "stopped", error: "This reply has stopped." };
    const name = args.name.trim();
    const prompt = args.prompt.trim();
    // jobs.create clips long names and prompts. The receipt must match the
    // complete instruction, including on a clean turn or a retry.
    if (name.length < 2 || name.length > 80 || prompt.length < 10 || prompt.length > 4000) {
      return { error: "Use a name of 2–80 characters and a complete prompt of 10–4,000 characters." };
    }
    const at = Date.parse(args.at);
    const now = Date.now();
    const zone = await timezoneOf(ctx);
    if (!Number.isFinite(at)) return { error: "Choose a valid one-time date and time." };
    const prior = await ctx.db.query("jobs").withIndex("by_origin_once", q =>
      q.eq("origin", conversationId).eq("runAt", at).eq("name", name))
      .filter(q => q.and(q.eq(q.field("prompt"), prompt), q.eq(q.field("pick"), undefined), q.eq(q.field("noteId"), undefined))).first();
    if (prior) {
      return prior.enabled ? { id: prior._id, nextRun: formatRun(at, zone) } :
        { state: "stopped", error: "That job already ran or was disabled. It was not created again." };
    }
    // Match the full instruction before considering any other card with this
    // name. Filter the prompt in SQLite to keep up to 4,000 characters out of the index.
    const exact = await ctx.db.query("approvals").withIndex("by_schedule_time", q =>
      q.eq("conversationId", conversationId).eq("followUp.name", name).eq("followUp.at", at))
      .filter(q => q.eq(q.field("followUp.prompt"), prompt)).order("desc").first();
    const pending = { state: "pending", message: "One decision is in Needs you. It is not scheduled yet. Continue independent work. Do not ask again, recreate it or wait." };
    if (exact?.followUp?.kind === "schedule") {
      if (exact.followUp.job) return { state: "changed", error: "The approved job has since changed or was removed. It was not recreated." };
      if (exact.status === "declined") return { state: "declined", error: "The owner declined. Do not retry." };
      if (await isPendingForOwner(ctx, exact)) return pending;
    }
    // A changed instruction replaces the pending card with this name.
    const latest = await ctx.db.query("approvals").withIndex("by_follow_up", q =>
      q.eq("conversationId", conversationId).eq("followUp.name", name)).order("desc").first();
    const waiting = latest && await isPendingForOwner(ctx, latest);
    // A late retry in this turn must not displace a newer instruction.
    if (exact && (exact.turnId === turn._id || at <= now)) {
      return { state: "expired", error: waiting
        ? "That decision expired. A different follow-up with this name is still in Needs you. Nothing was scheduled."
        : "That decision is no longer available. Nothing was scheduled." };
    }
    // A fresh turn can request a new decision after expiry. Even a clean
    // "yes" cannot create that job or reuse the old decision.
    if (turn.outsideAt === undefined && !exact && !waiting) {
      return await ctx.runMutation(internal.jobs.create, { name, prompt, at: args.at, origin: conversationId });
    }
    if (at <= now || /[\r\n]/.test(name) || /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(name + prompt)) {
      return { error: "Choose a future time, a single-line name and a plain-text instruction." };
    }
    if (latest?.status === "pending") await settleRow(ctx, latest, { approved: false, by: "timeout", followUp: false });
    const access = chat.access ?? "supervised";
    const why = waiting ? "This replaces a pending follow-up with the same name." : exact ? "The earlier decision expired." : "Perry read outside content.";
    const id = await ctx.db.insert("approvals", {
      kind: "tool", title: `Schedule “${name}” once?`, status: "pending", runnerId, conversationId, turnId: turn._id,
      createdAt: now, followUp: { kind: "schedule", executor: handle()?.device() ?? "", name, prompt, at, zone, access },
      detail: `${formatRun(at, zone)} · ${new Date(at).toISOString()}\n\n${why} This instruction will run once and report back to this chat. Access is capped at ${ACCESS_LABELS[access]}.\n\n${prompt}`,
    });
    await ask(ctx, id);
    return pending;
  },
});

/** Stop also covers decisions waiting after a successful text reply. */
export const stopPrepared = internalMutation({
  args: { conversationId: v.optional(v.id("conversations")) },
  handler: async (ctx, args) => {
    for (const kind of ["schedule", "mark"] as const) {
      const rows = await ctx.db.query("approvals").withIndex("by_prepared", q => q.eq("followUp.kind", kind).eq("status", "pending")).collect();
      for (const row of rows) {
        if (!args.conversationId || row.conversationId === args.conversationId) await settleRow(ctx, row, { approved: false, by: "timeout", followUp: false });
      }
    }
    const ready = await ctx.db.query("approvals").withIndex("by_prepared", q =>
      q.eq("followUp.kind", "mark").eq("status", "approved").gte("createdAt", Date.now() - APPROVAL_TTL_MS)).collect();
    for (const row of ready) {
      if (row.connectedAction?.state === "ready" && (!args.conversationId || row.conversationId === args.conversationId)) {
        await ctx.db.patch(row._id, { status: "expired" });
      }
    }
  },
});

// --- Perry's browser ---------------------------------------------------

/** Reserve a reviewable operation before any provider execution. The request id is scoped to its chat. */
export const connected = internalMutation({
  args: { conversationId: v.id("conversations"), turnId: v.id("codexTurns"), requestId: v.string(), scope: v.string(), slug: v.string(), learnable: v.optional(vLearnable),
    firstOutside: v.optional(v.boolean()), target: v.optional(v.string()), singleAccount: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    const chat = await ctx.db.get(args.conversationId);
    if (!turn || turn.conversationId !== args.conversationId || !chat || chat.contactId || !turn.runnerId
      || turn.status !== "running" || turn.stopRequested || turn.stopped || turn.preparation || await pausedAt(ctx)) throw new Error("Connected writes need an active owner reply.");
    if (args.scope.length > 12_000 || args.requestId.length > 160) throw new Error("This operation is too large to review. Prepare a smaller operation.");
    const now = Date.now();
    const plan = turn.readPlan;
    if (plan) {
      const runner = await ctx.db.get(turn.runnerId);
      const account = args.learnable?.where;
      if (!runner || runner.revoked || !turn.ownerTasks || plan.executor !== (handle()?.device() ?? "") || plan.until <= now ||
        !args.target || !plan.messages.includes(args.target) || args.learnable?.action !== "GMAIL_MARK_AS_READ" ||
        !account || (plan.account && plan.account !== account) || (!plan.explicit && !args.singleAccount)) {
        return { error: "This reply is limited to marking the owner's selected messages as read on the same account. Nothing was changed." };
      }
      if (!plan.account) await ctx.db.patch(turn._id, { readPlan: { ...plan, account } });
      const prior = await ctx.db.query("approvals").withIndex("by_mark", q =>
        q.eq("turnId", args.turnId).eq("connectedAction.message", args.target)).first();
      if (prior && prior.connectedAction?.requestId !== args.requestId) return { error: "This message already has a receipt. Keep the original requestId." };
    }
    const existing = await ctx.db.query("approvals").withIndex("by_connected_request", q => q.eq("conversationId", args.conversationId).eq("connectedAction.requestId", args.requestId)).unique();
    if (existing) {
      if (existing.connectedAction?.scope !== args.scope) return { error: "The account or arguments changed after this operation was prepared. Review a new operation with a new requestId; nothing was sent." };
      return { id: existing._id, prepared: !!existing.followUp, bounded: !!plan };
    }
    // Sending mail is never approved by full access: the owner sees this account, the recipients and the exact message.
    // A scoped rule the owner chose for this recipient still applies, and they can revoke it in Settings.
    const requiresConfirmation = /^(?:GMAIL|OUTLOOK)_(?:SEND|REPLY|FORWARD)(?:_|$)/i.test(args.slug);
    const learnable = turn.ownerTasks && (args.firstOutside || plan) ? args.learnable : undefined;
    const grant = chat.access === "full" && !requiresConfirmation && (!plan || plan.explicit) ? { status: "auto" as const, decidedBy: "trust" as const, decidedAt: now }
      : !plan || plan.rule ? await learnedRule(ctx, turn.runnerId, learnable, plan?.rule) : undefined;
    const prepared = !!plan && !grant;
    const id = await ctx.db.insert("approvals", {
      runnerId: turn.runnerId, turnId: args.turnId, conversationId: args.conversationId, kind: "tool",
      title: plan ? `Mark Gmail message ${args.target} as read?` : `Run ${args.slug}`,
      detail: plan ? `Account ${learnable?.where} · Remove only the Unread label from message ${args.target}.` : args.scope,
      createdAt: now, learnable, status: "pending", ...grant,
      ...(plan && prepared ? { followUp: { kind: "mark" as const, executor: plan.executor } } : {}),
      connectedAction: { requestId: args.requestId, scope: args.scope, turnId: args.turnId, state: "ready", requiresConfirmation,
        ...(plan ? { message: args.target } : {}) },
    });
    if (!grant) await ask(ctx, id);
    return { id, prepared, bounded: !!plan };
  },
});

/** A callback carries only a receipt ID. It cannot supply provider arguments. */
export const approvedMark = internalQuery({
  args: { id: v.id("approvals") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (row?.followUp?.kind !== "mark" || row.status !== "approved" || row.createdAt + APPROVAL_TTL_MS <= Date.now()
      || row.connectedAction?.state !== "ready" || !await activeForOwner(ctx, row)) return null;
    const turn = await ctx.db.get(row.connectedAction.turnId);
    return { ...row.connectedAction, singleAccount: !turn?.readPlan?.explicit };
  },
});

export const markUnavailable = internalMutation({
  args: { id: v.id("approvals") },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row?.followUp?.kind === "mark" && row.status === "approved" && row.connectedAction?.state === "ready") {
      await ctx.db.patch(id, { status: "expired", detail: "Not run. Permission, account or operation could not be verified." });
    }
  },
});

/** Atomic claim: an approval can enter the provider once, including after a process crash. */
export const claimConnected = internalMutation({
  args: { id: v.id("approvals"), turnId: v.id("codexTurns"), learnable: v.optional(vLearnable) },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    const action = row?.connectedAction;
    if (!row || !action) return { state: "declined" };
    if (action.state === "done") return { state: "done", result: action.result };
    if (action.state === "executing" && (action.startedAt ?? 0) < Date.now() - 60_000) {
      await ctx.db.patch(row._id, { connectedAction: { ...action, state: "unknown" } });
      return { state: "unknown" };
    }
    if (action.state !== "ready") return { state: action.state };
    if (action.turnId !== args.turnId || row.turnId !== args.turnId || !await activeForOwner(ctx, row)) return { state: "stopped" };
    if (row.status === "pending" && !answerable(row)) { await settleRow(ctx, row, { approved: false, by: "timeout" }); return { state: "expired" }; }
    if (row.status !== "approved" && row.status !== "auto") return { state: row.status };
    const turn = await ctx.db.get(args.turnId);
    if (!turn || turn.preparation || await pausedAt(ctx)) return { state: "stopped" };
    const chat = await ctx.db.get(turn.conversationId);
    const runner = await ctx.db.get(row.runnerId);
    if (!runner || runner.revoked || !chat || chat.contactId || (row.decidedBy === "trust" && chat.access !== "full")) return { state: "stopped" };
    if (action.message) {
      const plan = turn.readPlan;
      if (!plan || plan.executor !== (handle()?.device() ?? "") || plan.until <= Date.now() || !plan.messages.includes(action.message)
        || plan.account !== args.learnable?.where || args.learnable?.action !== "GMAIL_MARK_AS_READ"
        || (row.followUp && row.createdAt + APPROVAL_TTL_MS <= Date.now())) return { state: "stopped" };
    }
    // A later call reusing the request id must not claim a clean call's grant.
    if (row.decidedBy === "rule") {
      const rule = row.ruleId && await ctx.db.get(row.ruleId);
      if (!args.learnable || row.learnable?.action !== args.learnable.action || row.learnable.where !== args.learnable.where
        || !rule || rule.paused || rule.runnerId !== row.runnerId || rule.learnable?.action !== args.learnable.action ||
        rule.learnable.where !== args.learnable.where || (action.message && turn.readPlan?.rule !== rule._id)) return { state: "stopped" };
    }
    await ctx.db.patch(row._id, { connectedAction: { ...action, state: "executing", startedAt: Date.now() } });
    return { state: "claimed" };
  },
});

export const finishConnected = internalMutation({
  args: { id: v.id("approvals"), result: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row?.connectedAction || !["executing", "unknown"].includes(row.connectedAction.state)) return;
    await ctx.db.patch(row._id, { connectedAction: { ...row.connectedAction, state: args.result ? "done" : "unknown", ...(args.result ? { result: args.result } : {}) } });
    if (args.result && row.status === "approved" && row.learnable?.action.startsWith("GMAIL_SEND_EMAIL to ")) await recordDecision(ctx, row, true);
    if (args.result) await ctx.scheduler.runAfter(APPROVAL_TTL_MS, internal.approvals.forgetConnectedResult, { id: row._id });
  },
});

/** Retain the idempotency record, not an unbounded archive of provider response bodies. */
export const forgetConnectedResult = internalMutation({
  args: { id: v.id("approvals") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (row?.connectedAction?.result) await ctx.db.patch(row._id, { connectedAction: { ...row.connectedAction, result: undefined } });
  },
});

/**
 * A step in Perry's own browser that buys, sends, posts or the like (tools.ts,
 * browser). Asked like a command: where the chat speaks, on the pet, and on
 * the phone when the owner is away; a chat with Full access goes ahead. The
 * tool waits for the answer (decisionOf).
 */
export const askForBrowser = internalMutation({
  args: { conversationId: v.optional(v.id("conversations")), turnId: v.optional(v.id("codexTurns")), title: v.string(), detail: v.optional(v.string()), explicit: v.optional(v.boolean()), desktop: v.optional(v.boolean()), searchOrigin: v.optional(v.string()), phoneInput: v.optional(v.boolean()) },
  returns: v.object({ id: v.id("approvals"), status: v.string() }),
  handler: async (ctx, args) => {
    const chat = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    const runnerId = args.desktop && args.turnId ? (await ctx.db.get(args.turnId))?.runnerId
      : chat?.codexRunnerId ?? (await ctx.db.query("runners").first())?._id;
    if (!runnerId) throw new Error("No computer is connected to ask on.");
    const now = Date.now();
    if (args.title.length > 64_000 || (args.detail?.length ?? 0) > 64_000) throw new Error("Split this operation into smaller reviewable steps.");
    const row = { runnerId, conversationId: args.conversationId, turnId: args.turnId, phoneInput: args.phoneInput, kind: args.explicit ? "tool" as const : "browser" as const, title: args.title, detail: args.desktop && chat?.access === "full" ? undefined : args.detail, desktop: args.desktop, createdAt: now };
    if (!args.turnId || !await activeRequest(ctx, row)) throw new Error("This operation requires its active turn.");
    if (!args.phoneInput && chat?.access === "full") {
      const id = await ctx.db.insert("approvals", { ...row, status: "auto", decidedBy: "trust", decidedAt: now });
      return { id, status: "auto" };
    }
    const learnable = !args.explicit && args.searchOrigin?.startsWith("https://") && args.searchOrigin.length <= 300
      && (await ctx.db.get(args.turnId))?.ownerTasks ? { action: "Fill a search field without submitting", where: args.searchOrigin } : undefined;
    const grant = await learnedRule(ctx, runnerId, learnable);
    const id = await ctx.db.insert("approvals", { ...row, learnable, status: "pending", ...grant });
    if (grant) return { id, status: "auto" };
    await ask(ctx, id);
    return { id, status: "pending" };
  },
});

/** Where a browser step's request stands; one nobody answered in time is settled as expired. */
export const decisionOf = internalMutation({
  args: { id: v.id("approvals") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row) return "declined";
    if (!await activeRequest(ctx, row) || row.status === "pending" && row.createdAt < Date.now() - APPROVAL_TTL_MS) {
      await settleRow(ctx, row, { approved: false, by: "timeout" });
      return "expired";
    }
    return row.status;
  },
});

/** An interrupted browser call cannot use its outstanding approval later. */
export const cancelBrowser = internalMutation({
  args: { id: v.id("approvals") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (row && (row.kind === "browser" || row.kind === "tool") && row.status === "pending") await settleRow(ctx, row, { approved: false, by: "timeout", followUp: false });
    return null;
  },
});

export const cancelForTurn = internalMutation({
  args: { turnId: v.id("codexTurns"), finished: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const status of ["pending", "reviewing"] as const) {
      const rows = await ctx.db.query("approvals").withIndex("by_status", q => q.eq("status", status)).collect();
      for (const row of rows) if (row.turnId === args.turnId && !(args.finished && row.followUp)) await settleRow(ctx, row, { approved: false, by: "timeout", followUp: false });
    }
    return null;
  },
});

// --- Other people ----------------------------------------------------------

/**
 * Someone new wrote to Perry ("contact"), or Perry wants to write to someone
 * it has not talked with ("message"): asked like a command, where the owner
 * is (never in the chat with that person), and answered once for good
 * (contacts.decided). No computer is involved, but a request belongs to a
 * runner, so it is the one there is; with none, nothing can be asked, and
 * this returns null.
 */
export async function askAboutContact(ctx: MutationCtx, args: { kind: "contact" | "message"; contactId: Id<"contacts">; title: string; detail?: string; conversationId?: Id<"conversations"> }): Promise<Id<"approvals"> | null> {
  const runnerId = (await ctx.db.query("runners").first())?._id;
  if (!runnerId) return null;
  const id = await ctx.db.insert("approvals", {
    runnerId, kind: args.kind, contactId: args.contactId, title: args.title.slice(0, 900), detail: args.detail?.slice(0, 1000),
    ...(args.conversationId ? { conversationId: args.conversationId } : {}),
    status: "pending", createdAt: Date.now(),
  });
  await ask(ctx, id);
  return id;
}

/**
 * The owner's answer about someone who waits, from that person's own page (contacts.answerForDashboard), whether or
 * not a request about them is still open. An open one is settled with it. With none (it expired, or there was no
 * computer to ask on), the answer is recorded as a request answered the moment it was made, and nobody is asked.
 */
export async function answerAboutContact(ctx: MutationCtx, args: { contactId: Id<"contacts">; title: string; approved: boolean; device?: Id<"petDevices"> }): Promise<void> {
  const { by, device, name } = await deciderOf(ctx, args.device);
  let open: Doc<"approvals"> | null = null;
  for (const row of await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", "pending")).collect()) {
    if (row.kind !== "contact" || row.contactId !== args.contactId) continue;
    // Past its time but not settled yet: it expired, and this answer is recorded apart from it.
    if (!open && await isPendingForOwner(ctx, row)) open = row;
    else await settleRow(ctx, row, { approved: false, by: "timeout" });
  }
  if (!open) {
    const runnerId = (await ctx.db.query("runners").first())?._id;
    if (!runnerId) {
      // A request belongs to a runner (askAboutContact): with none there is nothing to record it on, only to do.
      await ctx.runMutation(internal.contacts.decided, { contactId: args.contactId, kind: "contact", approved: args.approved });
      return;
    }
    open = await ctx.db.get(await ctx.db.insert("approvals", { runnerId, kind: "contact", contactId: args.contactId, title: args.title.slice(0, 900), status: "pending", createdAt: Date.now() }));
  }
  await settleRow(ctx, open!, { approved: args.approved, by, device, name });
}

/** Answer preferences always need an explicit decision, even in full access.
 * Keep them quiet in Brain, Settings and the approval list. */
export async function askPreference(ctx: MutationCtx, proposalId: Id<"brainProposals">, detail: string) {
  const runner = await ctx.db.query("runners").first();
  if (!runner) return; // Settings can still settle the proposal on an unpaired install.
  const approvalId = await ctx.db.insert("approvals", {
    runnerId: runner._id, kind: "brain", proposalId, title: "Remember this answer preference?",
    detail, status: "pending", createdAt: Date.now(),
  });
  await ctx.db.patch(proposalId, { approvalId });
  await ctx.scheduler.runAfter(BRAIN_TTL_MS + 1, internal.approvals.expireUnanswered, { id: approvalId });
}

// --- Asking the owner ---------------------------------------------------

/** Ask where the request's conversation speaks, and see whether the owner is around to answer it there. */
async function ask(ctx: MutationCtx, id: Id<"approvals">) {
  const row = await ctx.db.get(id);
  if (row) await ctx.scheduler.runAfter(Math.max(0, row.createdAt + ttlOf(row) - Date.now() + 1), internal.approvals.expireUnanswered, { id });
  // Phone input and text to type on the desktop can include private screen data. Keep the full request inside Perry.
  if (row?.phoneInput === undefined && !row?.desktop && !row?.followUp) {
    await ctx.scheduler.runAfter(0, internal.approvals.promptOnTelegram, { id });
    await ctx.scheduler.runAfter(0, internal.approvals.promptOnWhatsApp, { id });
    await ctx.scheduler.runAfter(0, internal.approvals.escalate, { id });
  }
  // The phone app, which says when it may go itself (notify.ts). Desktop reviews stay in the dashboard.
  if (!row?.desktop) await ctx.scheduler.runAfter(0, internal.notify.app, { kind: "approval", id, askedAt: Date.now() });
  // Its Live Activity says the reply needs the owner.
  if (row?.conversationId) await touchActivity(ctx, row.conversationId);
}

/** The deadline survives an offline runner; a late answer can only request a fresh recheck. */
export const expireUnanswered = internalMutation({
  args: { id: v.id("approvals") }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const row = await ctx.db.get(args.id);
    if (row?.status === "pending" && !answerable(row)) await settleRow(ctx, row, { approved: false, by: "timeout" });
    return null;
  },
});

/**
 * A request from a web chat (or a job reporting to one) is asked there and on
 * the pet. When the owner is away from the computer, it goes to their
 * messaging app too, as a to-do reminder does: at once when the pet says they
 * have stepped away, or, with no pet running to say, once it has waited
 * ESCALATE_MS unanswered. While the pet sees them at the computer, it stays
 * there. The first answer anywhere settles it.
 */
export const escalate = internalMutation({
  args: { id: v.id("approvals"), late: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row || !answerable(row) || row.telegramMessageId || row.whatsappChatId) return null;
    if ((await targetOf(ctx, row.conversationId))?.channel !== "web") return null;
    const phone = await targetOf(ctx);
    if (!phone || phone.channel === "web") return null;
    const presence = await presenceOf(ctx);
    if (presence === "away" || (presence === "unknown" && args.late)) {
      await ctx.scheduler.runAfter(0, phone.channel === "telegram" ? internal.approvals.promptOnTelegram : internal.approvals.promptOnWhatsApp, { id: row._id, home: true });
      return null;
    }
    // Look again in a while, until it is answered or expires: the owner may walk away.
    await ctx.scheduler.runAfter(args.late ? 60_000 : ESCALATE_MS, internal.approvals.escalate, { id: row._id, late: true });
    return null;
  },
});

// --- Telegram ------------------------------------------------------------

export const ASK = { command: "run", file: "change files", write: "write a file", browser: "do this in its browser", contact: "talk with someone new", message: "message someone", brain: "tidy Brain", tool: "confirm a tool request", permission: "use additional computer access" } as const;
/** Who is asking: the computer for what runs on it, Perry itself for talking with people. */
export const asker = async (ctx: QueryCtx, row: Doc<"approvals">) =>
  row.kind === "contact" || row.kind === "message" || row.kind === "brain" ? (await readPersona(ctx)).name : (await ctx.db.get(row.runnerId))?.name;

type View = Doc<"approvals"> & { runner: string; chat?: string };

export const view = internalQuery({
  args: { id: v.id("approvals") },
  handler: async (ctx, args): Promise<View | null> => {
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    const chat = row.conversationId ? await ctx.db.get(row.conversationId) : null;
    return { ...row, runner: (await asker(ctx, row)) ?? "A runner", chat: chat?.title };
  },
});

function promptText(row: View): string {
  return [
    `${row.runner} wants to ${ASK[row.kind]}${row.chat ? ` (${row.chat})` : ""}:`,
    row.title,
    row.cwd ? `in ${row.cwd}` : null,
    row.detail ? row.detail : null,
    row.connectedAction && (row.detail?.length ?? 0) > 800 ? "Open the dashboard to review the complete operation before approving." : null,
    row.review ? `Reviewer: ${row.review.verdict}. ${row.review.reason}` : null,
    row.alwaysAllow ? `Always allow saves a rule for ${describeRule(row.alwaysAllow, row.cwd)}.` : null,
  ].filter(Boolean).join("\n\n");
}

/** The same prompt as Telegram HTML: what it wants in bold, the command as code, where in monospace. */
function promptHtml(row: View, outcome?: string): string {
  return [
    `🔐 <b>${escapeHtml(row.runner)} wants to ${ASK[row.kind]}</b>${row.chat ? ` · <i>${escapeHtml(row.chat)}</i>` : ""}`,
    `<pre>${escapeHtml(row.title)}</pre>`,
    row.cwd ? `📁 <code>${escapeHtml(row.cwd)}</code>` : null,
    row.detail ? escapeHtml(row.detail) : null,
    row.review ? `<i>Reviewer: ${escapeHtml(row.review.verdict)}. ${escapeHtml(row.review.reason)}</i>` : null,
    row.alwaysAllow && !outcome ? `<i>Always allow saves a rule for ${escapeHtml(describeRule(row.alwaysAllow, row.cwd))}.</i>` : null,
    outcome ? `<b>${escapeHtml(outcome)}</b>` : null,
  ].filter(Boolean).join("\n\n");
}

const WHERE = { terminal: " in the terminal", dashboard: " in the dashboard", phone: " on the phone", desktop: " in the desktop app", telegram: " on Telegram", whatsapp: " on WhatsApp" } as const;

function outcomeText(row: View): string {
  const where = row.decidedBy && row.decidedBy in WHERE ? WHERE[row.decidedBy as keyof typeof WHERE] : "";
  if (row.status === "approved") return `Approved${where}${row.ruleId ? ", and always allowed from now on" : ""}.`;
  if (row.status === "declined") return `Declined${where}.`;
  if (row.status === "expired") return "Nobody answered in time, so it was declined.";
  if (row.status === "auto" && row.decidedBy === "trust") return "Allowed: the chat is on Full access now.";
  return "Answered.";
}

// Adapted from vercel/eve (Apache-2.0): packages/eve/src/public/channels/telegram/hitl.ts
/** Approve and Decline side by side, and Always allow under them when the request can be remembered. */
function buttonsFor(row: View): Buttons {
  if (row.connectedAction && (row.detail?.length ?? 0) > 800) return [[{ text: "Decline", data: `ap:${row._id}:n` }]];
  const rows: Buttons = [[{ text: "Approve", data: `ap:${row._id}:y` }, { text: "Decline", data: `ap:${row._id}:n` }]];
  if (row.alwaysAllow) rows.push([{ text: "Always allow", data: `ap:${row._id}:a` }]);
  return rows;
}

/**
 * Ask the owner on Telegram, where the request's conversation speaks
 * (channels.ts): its Telegram chat, or for a job the chat it was set up in or
 * the messaging channel. A request from a web chat is asked there only, so
 * talking on the web brings nothing to Telegram. The owner can turn this off.
 */
export const promptOnTelegram = internalAction({
  args: { id: v.id("approvals"), home: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await ctx.runQuery(internal.installation.get, {});
    if (!install?.claimedAt || !install.ownerExternalId || install.ownerChannel !== "telegram") return null;
    if (install.telegramApprovals === false) return null;
    const row = await ctx.runQuery(internal.approvals.view, { id: args.id });
    if (row?.status !== "pending" || row.telegramMessageId) return null;
    const target: Target | null = await ctx.runQuery(internal.channels.target, { conversationId: args.home ? undefined : row.conversationId });
    if (target?.channel !== "telegram" || target.externalId !== install.ownerExternalId) return null;
    // No chat of its own there: Telegram would stand in for the owner's phone, which push is instead (C11).
    if (!target.conversationId && await ctx.runQuery(internal.push.replaces, { kind: "approval" })) return null;
    try {
      const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
      const chunks = chunkMessage(promptText(row), 3000);
      for (const chunk of chunks.slice(0, -1)) await sendMessage(token, install.ownerExternalId, chunk, { verbatim: true });
      const messageId = await sendButtons(token, install.ownerExternalId, chunks.at(-1)!, buttonsFor(row), { verbatim: true, html: chunks.length === 1 ? promptHtml(row) : undefined });
      await ctx.runMutation(internal.approvals.promptSent, { id: args.id, chatId: install.ownerExternalId, messageId });
    } catch (error) {
      console.error(`could not ask on Telegram: ${String(error)}`);
    }
    return null;
  },
});

export const promptSent = internalMutation({
  args: { id: v.id("approvals"), chatId: v.string(), messageId: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    await ctx.db.patch(row._id, { telegramChatId: args.chatId, telegramMessageId: args.messageId });
    // Answered somewhere else while the prompt was on its way.
    if (row.status !== "pending") await ctx.scheduler.runAfter(0, internal.approvals.showOutcomeOnTelegram, { id: row._id });
    return null;
  },
});

/** Rewrite the prompt with the outcome and take its buttons away, so it cannot be answered twice. */
export const showOutcomeOnTelegram = internalAction({
  args: { id: v.id("approvals") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.runQuery(internal.approvals.view, { id: args.id });
    if (!row?.telegramChatId || !row.telegramMessageId || row.status === "pending") return null;
    try {
      const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
      const chunks = chunkMessage(promptText(row), 3000);
      await editButtons(token, row.telegramChatId, row.telegramMessageId, `${chunks.at(-1)}\n\n${outcomeText(row)}`, [], { verbatim: true, html: chunks.length === 1 ? promptHtml(row, outcomeText(row)) : undefined });
    } catch (error) {
      console.error(`could not update the Telegram prompt: ${String(error)}`);
    }
    return null;
  },
});

/**
 * A tap on an approval button: `ap:<approval id>:y|n|a`. The id in the button
 * is not a credential; only the stored owner's tap counts. Returns the note
 * shown on the owner's phone.
 */
export const answerFromTelegram = internalMutation({
  args: { senderId: v.string(), data: v.string() },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const install = await ctx.db.query("installation").unique();
    if (!install?.claimedAt || install.ownerChannel !== "telegram" || install.ownerExternalId !== args.senderId) {
      return "Only the owner can answer this.";
    }
    const match = /^ap:([a-z0-9]+):([yna])$/.exec(args.data);
    const id = match ? ctx.db.normalizeId("approvals", match[1]) : null;
    if (!match || !id) return "That button is not recognised.";
    const row = await ctx.db.get(id);
    if (!row) return "That request is gone.";
    if (row.status === "pending" && !answerable(row)) {
      // Its runner never came back to time it out; close it, and its buttons, now.
      await settleRow(ctx, row, { approved: false, by: "timeout" });
      return "That request has expired.";
    }
    if (!answerable(row)) return "That was already answered.";
    const choice = match[2];
    if (choice !== "n" && row.connectedAction && (row.detail?.length ?? 0) > 800) return "Review the complete operation in the dashboard before approving.";
    await settleRow(ctx, row, { approved: choice !== "n", by: "telegram", always: choice === "a" });
    return choice === "n" ? "Declined." : choice === "a" && row.alwaysAllow ? "Approved, and always allowed." : "Approved.";
  },
});

/**
 * Ask the owner on WhatsApp, where the request's conversation speaks there
 * (channels.ts). WhatsApp has no buttons for an ordinary account, so the
 * answer is a reply: 1, 2 or 3 (answerFromWhatsApp).
 */
export const promptOnWhatsApp = internalAction({
  args: { id: v.id("approvals"), home: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.runQuery(internal.approvals.view, { id: args.id });
    if (row?.status !== "pending" || row.whatsappChatId) return null;
    const target: Target | null = await ctx.runQuery(internal.channels.target, { conversationId: args.home ? undefined : row.conversationId });
    if (target?.channel !== "whatsapp") return null;
    if (!target.conversationId && await ctx.runQuery(internal.push.replaces, { kind: "approval" })) return null;
    const fence = "```";
    const ask = [
      `🔐 **${row.runner} wants to ${ASK[row.kind]}**${row.chat ? ` · _${row.chat}_` : ""}`,
      `${fence}\n${row.title}\n${fence}`,
      row.cwd ? `📁 \`${row.cwd}\`` : null,
      row.detail ? row.detail : null,
      row.review ? `_Reviewer: ${row.review.verdict}. ${row.review.reason}_` : null,
      row.connectedAction && (row.detail?.length ?? 0) > 800
        ? `Review the complete operation in the dashboard before approving. Reply **decline ${row._id.slice(-8)}** to decline.`
        : `Request **${row._id.slice(-8)}**. Reply **approve ${row._id.slice(-8)}** or **decline ${row._id.slice(-8)}**${row.alwaysAllow ? `, or **always ${row._id.slice(-8)}** (${describeRule(row.alwaysAllow, row.cwd)})` : ""}.`,
    ].filter(Boolean).join("\n\n");
    if (await ctx.runMutation(internal.whatsapp.send, { to: target.externalId, text: ask, approvalId: args.id })) {
      await ctx.runMutation(internal.approvals.askedOnWhatsApp, { id: args.id, chatId: target.externalId });
    }
    return null;
  },
});

export const askedOnWhatsApp = internalMutation({
  args: { id: v.id("approvals"), chatId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.patch(args.id, { whatsappChatId: args.chatId });
    return null;
  },
});

/**
 * A reply in a WhatsApp chat where an approval is waiting: 1 (or yes) approves,
 * 2 (or no) declines, 3 (or always) approves and saves the rule. Anything else
 * is not an answer and goes to the assistant. Returns what to tell the owner.
 */
export const answerFromWhatsApp = internalMutation({
  args: { chatId: v.string(), text: v.string(), replyTo: v.optional(v.string()) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args): Promise<string | null> => {
    const word = args.text.trim().toLowerCase().replace(/[.!]+$/, "");
    const choices: Record<string, "y" | "n" | "a"> = { "1": "y", yes: "y", y: "y", approve: "y", "2": "n", no: "n", n: "n", decline: "n", "3": "a", always: "a" };
    const [verb, code, ...extra] = word.split(/\s+/);
    const choice = choices[verb];
    if (!choice) return null;
    if (extra.length) return null;
    const quoted = args.replyTo ? await ctx.db.query("whatsappOutbox").withIndex("by_message", q => q.eq("messageId", args.replyTo)).unique() : null;
    if (args.replyTo && (!quoted?.approvalId || quoted.to !== args.chatId)) return null;
    const pending = (await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", "pending")).order("desc").collect())
      .filter(row => row.whatsappChatId === args.chatId && (!code || row._id.endsWith(code)) && (!quoted?.approvalId || row._id === quoted.approvalId));
    const current = [];
    let active = 0;
    let waitingDelivery = false;
    for (const row of pending) if (answerable(row) && await activeRequest(ctx, row)) {
      active++;
      const prompts = await ctx.db.query("whatsappOutbox").withIndex("by_approval", q => q.eq("approvalId", row._id)).collect();
      if (prompts.length && prompts.every(prompt => prompt.state === "sent")) current.push(row);
      else waitingDelivery = true;
    }
    if (active > 1) return "Several requests are waiting. Reply approve or decline followed by the request code. Nothing was approved.";
    if (!current.length && waitingDelivery) return "The complete request is still arriving. Wait for all its parts; nothing was approved.";
    if (!current.length) return code ? "That request is no longer active. Nothing was approved." : null;
    if (current.length !== 1) return "Several requests are waiting. Reply approve or decline followed by the request code. Nothing was approved.";
    const waiting = current[0];
    if (!answerable(waiting)) {
      await settleRow(ctx, waiting, { approved: false, by: "timeout" });
      return "That request had expired, so it was declined.";
    }
    if (choice !== "n" && waiting.connectedAction && (waiting.detail?.length ?? 0) > 800) return "Review the complete operation in the dashboard before approving.";
    await settleRow(ctx, waiting, { approved: choice !== "n", by: "whatsapp", always: choice === "a" });
    return choice === "n" ? "Declined." : choice === "a" && waiting.alwaysAllow ? "Approved, and always allowed from now on." : "Approved.";
  },
});

/** Clear the tapped button's spinner. Cosmetic, so a failure is only logged. */
export const acknowledgeTap = internalAction({
  args: { callbackId: v.string(), note: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    try {
      const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
      await answerCallback(token, args.callbackId, args.note);
    } catch (error) {
      console.warn(`could not acknowledge a button tap: ${String(error)}`);
    }
    return null;
  },
});

// --- Dashboard -----------------------------------------------------------

type Review = NonNullable<Doc<"approvals">["review"]>;

export type PendingApproval = {
  id: Id<"approvals">;
  kind: Doc<"approvals">["kind"];
  title: string;
  detail?: string;
  /** Compact surfaces must open the complete card before offering approval. */
  reviewRequired?: boolean;
  cwd?: string;
  paths?: string[];
  runner: string;
  chat?: { id: Id<"conversations">; title: string };
  review?: Review;
  /** What "Always allow" would save, in words. Unset means it cannot be remembered. */
  alwaysAllow?: string;
  /** A change to Brain: the lines now, and the lines after, which the owner may edit before approving. */
  proposal?: {
    kind: string; before: string[]; after: string[]; page?: { id: Id<"notes">; title: string };
    /** Rearranging Brain: the page the lines go to and its section, or the new page's title. */
    target?: { id: Id<"notes">; title: string }; targetSection?: string; title?: string;
  };
  createdAt: number;
  expiresAt: number;
};

async function forDashboard(ctx: QueryCtx, row: Doc<"approvals">): Promise<PendingApproval> {
  const runner = await asker(ctx, row);
  const chat = row.conversationId ? await ctx.db.get(row.conversationId) : null;
  const proposal = row.proposalId ? await ctx.db.get(row.proposalId) : null;
  const page = proposal ? await ctx.db.get(proposal.rollupPageId ?? proposal.pageId) : null;
  const target = proposal?.targetPageId ? await ctx.db.get(proposal.targetPageId) : null;
  return {
    id: row._id,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    ...(row.followUp ? { reviewRequired: true } : {}),
    cwd: row.cwd,
    paths: row.paths,
    runner: runner ?? "a runner",
    chat: chat ? { id: chat._id, title: chat.title ?? "Untitled chat" } : undefined,
    review: row.review,
    alwaysAllow: row.alwaysAllow ? describeRule(row.alwaysAllow, row.cwd) : undefined,
    ...(proposal ? { proposal: { kind: proposal.kind, before: proposal.before.map((line) => line.text), after: proposal.after, ...(page ? { page: { id: page._id, title: page.title } } : {}),
      ...(target ? { target: { id: target._id, title: target.title } } : {}), ...(proposal.targetSection ? { targetSection: proposal.targetSection } : {}), ...(proposal.title ? { title: proposal.title } : {}) } } : {}),
    createdAt: row.createdAt,
    expiresAt: row.createdAt + ttlOf(row),
  };
}

/** A selected approval remains reviewable even when it is outside the recent list. */
export const active = query({
  args: { key: v.string(), id: v.string() },
  handler: async (ctx, args): Promise<PendingApproval | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("approvals", args.id);
    const row = id ? await ctx.db.get(id) : null;
    return row && await isPendingForOwner(ctx, row) ? await forDashboard(ctx, row) : null;
  },
});

/** Count every active request; the recent review list is deliberately capped. */
export const pendingCount = query({
  args: { key: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const rows = await ctx.db.query("approvals").withIndex("by_status", q => q.eq("status", "pending").gt("createdAt", Date.now() - BRAIN_TTL_MS)).collect();
    const valid = await Promise.all(rows.map(row => isPendingForOwner(ctx, row)));
    return valid.filter(Boolean).length;
  },
});

/** What is waiting for the owner, newest first. */
export const pending = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<PendingApproval[]> => {
    assertDashboardKey(args.key);
    const rows = (await ctx.db.query("approvals")
      .withIndex("by_status", (q) => q.eq("status", "pending").gt("createdAt", Date.now() - BRAIN_TTL_MS))
      .order("desc")
      .take(60))
      .filter(answerable);
    const valid = await Promise.all(rows.map(row => isPendingForOwner(ctx, row)));
    return await Promise.all(rows.filter((_row, index) => valid[index]).slice(0, 20).map(row => forDashboard(ctx, row)));
  },
});

/**
 * The owner's answer from the dashboard, the pet, or a paired app. First
 * answer wins. A device's call names the device (server/devices.ts), so an
 * answer from a phone or desktop app is recorded as such; a desktop pet's
 * stays the dashboard's.
 */
export const decide = mutation({
  args: {
    key: v.string(), id: v.id("approvals"), approved: v.boolean(), always: v.optional(v.boolean()),
    device: v.optional(v.id("petDevices")),
    /** A change to Brain approved with the owner's own words for what the lines become. */
    edited: v.optional(v.array(v.string())),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row) return false;
    const decider = await deciderOf(ctx, args.device);
    if (!await isPendingForOwner(ctx, row)) {
      // The same answer from the same caller again (a retry after a lost connection, a double tap) went through.
      // Another device's, or another answer, did not: approvals:outcome says who answered first (lib/idempotency.ts).
      if (row.status !== (args.approved ? "approved" : "declined") || !sameDecider({ by: row.decidedBy, device: row.decidedDevice }, decider)) return false;
      // Only what the first answer did is confirmed: an "always" that made its rule, an edit that was kept.
      if (args.approved && args.always && row.alwaysAllow && !row.ruleId) return false;
      if (args.approved && args.edited && row.kind === "brain" && row.proposalId) {
        const proposal = await ctx.db.get(row.proposalId);
        if (!proposal?.edited || JSON.stringify(proposal.after) !== JSON.stringify(editedLines(args.edited))) return false;
      }
      return true;
    }
    if (args.approved && args.edited && row.kind === "brain" && row.proposalId && !await editProposal(ctx, row.proposalId, args.edited)) return false;
    await settleRow(ctx, row, { approved: args.approved, by: decider.by, always: args.always, device: decider.device, name: decider.name });
    return true;
  },
});

export type DecidedApproval = {
  id: Id<"approvals">;
  kind: Doc<"approvals">["kind"];
  title: string;
  effect?: string;
  cwd?: string;
  paths?: string[];
  runner: string;
  status: Doc<"approvals">["status"];
  decidedBy?: Doc<"approvals">["decidedBy"];
  /** The device that answered by name, when a phone or desktop app did: "Answered on Mani's iPhone". */
  decidedByName?: string;
  review?: Review;
  ruleId?: Id<"approvalRules">;
  createdAt: number;
  decidedAt?: number;
};

/** An owner's decision and the provider's receipt answer different questions. */
function effectOf(row: Doc<"approvals">): string | undefined {
  const step = row.followUp;
  if (step?.kind === "schedule" && step.job) return `Scheduled once · ${formatRun(step.at, step.zone)}`;
  const op = row.connectedAction;
  if (!op?.message || row.status === "pending") return;
  const account = row.learnable?.where;
  if (op.state === "done") return `Marked as read on ${account}`;
  if (op.state === "unknown" || (op.state === "executing" && (op.startedAt ?? 0) < Date.now() - 60_000)) return `Outcome unknown. Check Gmail on ${account}. Perry will not retry.`;
  if (op.state === "executing") return `Sent to Gmail on ${account}. Awaiting a receipt.`;
  if (["declined", "expired"].includes(row.status) || row.createdAt + APPROVAL_TTL_MS < Date.now()) return "Not run. Nothing changed.";
  return `Waiting to run on ${account}`;
}

/** What was asked lately and how each was settled, including what ran without asking. */
export const recent = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<DecidedApproval[]> => {
    assertDashboardKey(args.key);
    const rows = await ctx.db.query("approvals").order("desc").take(25);
    const names = new Map<Id<"runners">, string>();
    for (const row of rows) {
      if (!names.has(row.runnerId)) names.set(row.runnerId, (await ctx.db.get(row.runnerId))?.name ?? "a runner");
    }
    return rows.map((row) => ({
      id: row._id,
      kind: row.kind,
      title: row.title,
      cwd: row.cwd,
      runner: names.get(row.runnerId)!,
      status: row.status,
      effect: effectOf(row),
      decidedBy: row.decidedBy,
      ...(row.decidedByName ? { decidedByName: row.decidedByName } : {}),
      review: row.review,
      ruleId: row.ruleId,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
    }));
  },
});

/**
 * What became of one approval and who settled it, for a device whose answer came second: "Answered on Mani's iPhone:
 * approved." Null when there is no such approval. `pending` while it still waits.
 */
export const outcome = query({
  args: { key: v.string(), id: v.string() },
  handler: async (ctx, args): Promise<{ status: Doc<"approvals">["status"]; decidedBy?: Doc<"approvals">["decidedBy"]; decidedByName?: string; decidedAt?: number; text: string } | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("approvals", args.id);
    const row = id ? await ctx.db.get(id) : null;
    if (!row) return null;
    const where = whereAnswered(row.decidedBy, row.decidedByName);
    const text = row.status === "approved" ? `Answered${where}: approved.` : row.status === "declined" ? `Answered${where}: declined.`
      : row.status === "expired" ? "Nobody answered in time, so it was declined." : row.status === "auto" ? "Allowed without asking." : "Still waiting for an answer.";
    return { status: row.status, decidedBy: row.decidedBy, ...(row.decidedByName ? { decidedByName: row.decidedByName } : {}), decidedAt: row.decidedAt, text };
  },
});

/** One dashboard notice at a time, including decisions made away from the dashboard. */
export const suggestion = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    assertDashboardKey(key);
    const row = await ctx.db.query("approvalCounts").withIndex("by_state", q => q.eq("state", "offered")).first();
    if (!row) return null;
    return { id: row._id, ...row.learnable, approvals: row.approvals, runner: (await ctx.db.get(row.runnerId))?.name ?? "a runner" };
  },
});

export const answerSuggestion = mutation({
  args: { key: v.string(), id: v.id("approvalCounts"), allow: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row || row.state !== "offered" || row.denials) throw new Error("This suggestion is no longer available.");
    const now = Date.now();
    await ctx.db.patch(row._id, { state: "closed", updatedAt: now });
    if (args.allow) await ctx.db.insert("approvalRules", {
      runnerId: row.runnerId, kind: "learned", learnable: row.learnable, approvals: row.approvals, uses: 0, createdAt: now,
    });
    return null;
  },
});

export type ApprovalRule = {
  id: Id<"approvalRules">;
  runner: string;
  kind: Doc<"approvalRules">["kind"];
  approvals: number;
  command?: string;
  prefix: boolean;
  cwd?: string;
  pathPrefix?: string;
  description: string;
  uses: number;
  lastUsedAt?: number;
  createdAt: number;
};

function describeScope(scope: NonNullable<Doc<"approvalRules">["learnable"]>) {
  const action = scope.action === "GMAIL_MARK_AS_READ" ? "Mark Gmail messages as read" : scope.action;
  return `${action} · ${scope.where}`;
}

/** Everything the owner has said to always allow, on every runner. */
export const rules = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<ApprovalRule[]> => {
    assertDashboardKey(args.key);
    const rows = await ctx.db.query("approvalRules").order("desc").filter(q => q.eq(q.field("paused"), undefined)).collect();
    return await Promise.all(rows.map(async (rule) => ({
      id: rule._id,
      runner: (await ctx.db.get(rule.runnerId))?.name ?? "a runner",
      kind: rule.kind,
      command: rule.command,
      prefix: Boolean(rule.prefix),
      cwd: rule.cwd,
      pathPrefix: rule.pathPrefix,
      description: rule.learnable ? describeScope(rule.learnable) : describeRule(rule, rule.cwd),
      approvals: rule.approvals ?? 1,
      uses: rule.uses,
      lastUsedAt: rule.lastUsedAt,
      createdAt: rule.createdAt,
    })));
  },
});

/** Forget a rule. The next matching request is asked again. */
export const deleteRule = mutation({
  args: { key: v.string(), id: v.id("approvalRules") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (await ctx.db.get(args.id)) await ctx.db.delete(args.id);
    return null;
  },
});

export const knownRules = query({
  args: { key: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { key, paginationOpts }) => {
    assertDashboardKey(key);
    const result = await ctx.db.query("approvalRules").order("desc").paginate(paginationOpts);
    return { ...result, page: await Promise.all(result.page.map(async (rule) => {
      const scope = rule.learnable ?? rule.paused?.scope;
      return {
        id: rule._id, paused: !!rule.paused, runner: (await ctx.db.get(rule.runnerId))?.name ?? "a computer",
        description: scope ? describeScope(scope) : rule.command && !rule.prefix
          ? [rule.command, rule.cwd].filter(Boolean).join(" · ") : describeRule(rule, rule.cwd),
      };
    })) };
  },
});

/** Keep the verified scope on the server, outside the exact-match index while paused. */
export const pauseRule = mutation({
  args: { key: v.string(), id: v.id("approvalRules"), paused: v.boolean() },
  handler: async (ctx, { key, id, paused }) => {
    assertDashboardKey(key);
    const rule = await ctx.db.get(id);
    if (!rule || !!rule.paused === paused) return;
    const scope = rule.learnable ?? rule.paused?.scope;
    await ctx.db.patch(id, {
      paused: paused ? { scope } : undefined,
      ...(scope ? { learnable: paused ? undefined : scope } : {}),
    });
  },
});
