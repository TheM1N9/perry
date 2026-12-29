import { TURN_ERROR_CODES } from "../lib/turn-errors";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { vLearnable } from "./lib/approvalLearning";
import { vNotices, vNoticeActions, vNoticeClass, vRecap } from "./lib/notices";

export const vScreenshotRetention = v.union(v.literal("off"), v.literal("day"), v.literal("keep"));
export const vScreenshot = v.object({ id: v.id("screenLooks"), summary: v.string(), kept: v.boolean() });

export const vRoutineOffer = v.union(
  v.object({ kind: v.literal("job"), prompt: v.string(), schedule: v.optional(v.string()) }),
  v.object({ kind: v.literal("skill"), name: v.string(), inputs: v.string(), steps: v.array(v.string()) }),
);

export const vTurnErrorCode = v.union(...TURN_ERROR_CODES.map((code) => v.literal(code)));

export const vChannel = v.union(v.literal("telegram"), v.literal("web"), v.literal("whatsapp"));
/** The messaging apps the owner can pair; the web dashboard is always there. */
export const vMessenger = v.union(v.literal("telegram"), v.literal("whatsapp"));
/** Where the owner paused Perry: the dashboard, the desktop pet, or a phone. */
export const vPauseSource = v.union(v.literal("web"), v.literal("pet"), v.literal("telegram"), v.literal("whatsapp"));
/** What a Library item is, for its filter (convex/lib/library.ts). */
export const vLibraryKind = v.union(v.literal("image"), v.literal("document"), v.literal("media"), v.literal("other"));
/** How a Library item came to be: sent to Perry, generated, shared, written by a step, a browser screenshot, a look at the screen, added with library_add, or found in Perry's files folder. */
export const vLibraryHow = v.union(
  v.literal("upload"), v.literal("generated"), v.literal("shared"), v.literal("written"), v.literal("screenshot"), v.literal("look"), v.literal("added"), v.literal("folder"),
);
/** Where a Library item came from: a chat's app, the desktop pet, a schedule or a task, or Perry's files folder. */
export const vLibraryFrom = v.union(
  v.literal("web"), v.literal("telegram"), v.literal("whatsapp"), v.literal("pet"), v.literal("job"), v.literal("task"), v.literal("folder"),
);
/**
 * A message from someone else that started a turn in their chat, as its app names it (reactions.ts, guestTarget).
 * WhatsApp needs the whole key to react to it, a group's sender (participant) included; Telegram only the id.
 */
export const vGuestMessage = v.object({ id: v.string(), fromMe: v.optional(v.boolean()), remoteJid: v.optional(v.string()), participant: v.optional(v.string()) });
/** A file sent on Telegram, before it is downloaded. */
export const vTelegramMedia = v.object({ fileId: v.string(), fileName: v.string(), contentType: v.string(), size: v.optional(v.number()) });
/** A file someone sent, kept in storage until a turn takes it (brain.handleTurn, storedMedia). */
export const vStoredFile = v.object({ storageId: v.id("_storage"), fileName: v.string(), contentType: v.string(), size: v.number() });
export const vMemoryKind = v.union(v.literal("profile"), v.literal("core"), v.literal("daily"));
/** What a line in `memories` is: a memory of one of the three layers, or a line of one of the owner's pages (pages.ts). */
export const vLineKind = v.union(vMemoryKind, v.literal("page"));
/** What a page of memory is (lib/pages.ts, PageKind); an ordinary page has none. */
export const vPageKind = v.union(v.literal("about"), v.literal("remember"), v.literal("journal"), v.literal("journey"), v.literal("person"), v.literal("chat"));
/** Who wrote a page's line: the owner, Perry in a chat, or a scheduled job. */
export const vLineBy = v.union(v.literal("owner"), v.literal("assistant"), v.literal("job"));
/**
 * Tokens a run used, named after OpenTelemetry's gen_ai.usage.* attributes.
 * Cached input is part of input, and reasoning part of output.
 */
export const vUsage = v.object({
  inputTokens: v.optional(v.number()),
  cachedInputTokens: v.optional(v.number()),
  /** Tokens written to the prompt cache, also part of input; unset where the engine does not report them. */
  cacheWriteTokens: v.optional(v.number()),
  outputTokens: v.optional(v.number()),
  reasoningTokens: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
});
/** The engine items a run's trace records (runner/trace.ts maps each engine's canonical items to these). See runSpans. */
export const vSpanKind = v.union(
  v.literal("command"), v.literal("fileChange"), v.literal("mcpToolCall"), v.literal("dynamicToolCall"),
  v.literal("webSearch"), v.literal("imageGeneration"), v.literal("reasoning"), v.literal("commentary"), v.literal("plan"),
);
export const vSpanStatus = v.union(v.literal("running"), v.literal("ok"), v.literal("error"), v.literal("declined"));
/** Where a memory came from: the owner, tool output such as a web page or email, or a scheduled job. */
export const vMemoryOrigin = v.union(v.literal("owner"), v.literal("tool"), v.literal("job"));
/** A file a Codex turn is given: on the runner's machine, or at a URL it fetches first. */
export const vTurnAttachment = v.object({
  url: v.optional(v.string()),
  localPath: v.optional(v.string()),
  fileName: v.string(),
  contentType: v.string(),
});

export const vFileDelivery = v.object({ caption: v.optional(v.string()), replyTo: v.optional(v.string()), voiceNote: v.optional(v.boolean()) });
/** One connected account the Heartbeat reads: when it was last read in full, the ids it already showed, and why it could not be read (lib/mailwatch.ts). */
export const vSource = v.object({ key: v.string(), label: v.string(), checkedAt: v.optional(v.number()), seen: v.array(v.string()), problem: v.optional(v.string()) });

/**
 * An event that starts a job (jobs.ts, server/triggers.ts): one Composio sends
 * from a connected app (a new email, a pull request), by the trigger instance
 * made for it; or a new file in a folder on this computer. `label` says it as
 * the owner would: "When a new Gmail message arrives".
 */
export const vTrigger = v.union(
  v.object({
    kind: v.literal("app"),
    toolkit: v.string(),
    slug: v.string(),
    config: v.optional(v.any()),
    /** Composio's trigger instance, which its events name. */
    instanceId: v.string(),
    label: v.string(),
  }),
  v.object({ kind: v.literal("meeting"), label: v.string() }),
  v.object({ kind: v.literal("folder"), path: v.string(), label: v.string() }),
);
/** What the desktop pet can do beyond screen and front-window captures. */
export const vDesktop = v.object({ control: v.boolean(), namedWindow: v.boolean(), point: v.optional(v.boolean()), batch: v.optional(v.boolean()) });
/** How a runner decides what needs the owner. See approvals.ts. */
export const vPolicy = v.union(v.literal("ask"), v.literal("review"), v.literal("trust"));
/**
 * How far a chat's Codex turns may reach (lib/commands.ts, Access). Supervised
 * ("Ask"): Codex's workspace-write sandbox, and anything beyond it asks the
 * owner. Auto: no sandbox, with a Codex reviewer checking each command. Full:
 * no sandbox, and Codex never asks.
 */
export const vAccess = v.union(v.literal("supervised"), v.literal("auto"), v.literal("full"));
/** Who asked Perry to update himself: the owner, with a click, or the night (updates.ts). */
export const vUpdateBy = v.union(v.literal("owner"), v.literal("nightly"));
/** A Codex model as `model/list` reports it, with the reasoning efforts it takes. Every engine reports its models this way. */
export const vCodexModel = v.object({
  id: v.string(),
  name: v.string(),
  isDefault: v.boolean(),
  /** Unset when reported by a runner from before thinking levels. */
  efforts: v.optional(v.array(v.string())),
  defaultEffort: v.optional(v.string()),
});
/** One voice on a call (convex/lib/meetings.ts SpeakerInfo). */
export const vSpeaker = v.object({
  name: v.optional(v.string()),
  /** "you" is the owner: their microphone, or a voice on a phone recording that matched theirs. */
  source: v.union(v.literal("you"), v.literal("them")),
  /** A name the write-up heard said to them ("Thanks, Priya"), for the owner to confirm; never used until they do. */
  suggested: v.optional(v.string()),
  /** The name came from a voice Perry remembers rather than from the owner this time. */
  recognised: v.optional(v.boolean()),
  /** The owner said "Not them" to a recognised name: it is not given again. */
  rejected: v.optional(v.boolean()),
  /** A suggested name the owner turned down: a later write-up does not offer it again. */
  dismissed: v.optional(v.string()),
});
/** The engine a chat, turn or job runs on (lib/engines.ts). */
export const vEngine = v.union(
  v.literal("codex"), v.literal("claude"), v.literal("grok"), v.literal("cursor"), v.literal("antigravity"), v.literal("opencode"),
  v.literal("fx"), v.literal("kiro"), v.literal("muse"), v.literal("pi"), v.literal("copilot"), v.literal("droid"), v.literal("kimi"),
  v.literal("devin"), v.literal("gemini"),
);
/** What the owner does to finish signing an engine in (lib/engines.ts, LoginInteraction). */
export const vLoginInteraction = v.union(
  v.object({ type: v.literal("browser"), url: v.string(), needsCode: v.optional(v.boolean()) }),
  v.object({ type: v.literal("deviceCode"), verificationUrl: v.string(), userCode: v.string() }),
  v.object({ type: v.literal("terminal"), command: v.string() }),
  v.object({ type: v.literal("credentials"), message: v.string() }),
);
/**
 * One engine on a runner, as its side-effect-free probe found it
 * (runner/engine.ts, EngineStatus). Only account metadata: the engine's
 * credentials stay in its own CLI on that computer.
 */
export const vEngineStatus = v.object({
  kind: vEngine,
  installed: v.boolean(),
  version: v.optional(v.string()),
  signedIn: v.boolean(),
  auth: v.object({ type: v.optional(v.string()), label: v.optional(v.string()), email: v.optional(v.string()), plan: v.optional(v.string()) }),
  models: v.array(vCodexModel),
  /** What to do next, such as "Run `grok login` on this computer". */
  message: v.optional(v.string()),
  error: v.optional(v.string()),
  /** The newest release of the engine's CLI, as that computer last looked it up. */
  latest: v.optional(v.string()),
  /** The command that updates the CLI there, for the way it was installed. */
  update: v.optional(v.string()),
  /** It can be locked down for a chat with someone else (runner/engine.ts, guestLockdown). Unset from a runner from before it said. */
  guestLockdown: v.optional(v.boolean()),
  images: v.optional(v.boolean()),
  audio: v.optional(v.boolean()),
  /** The ways in, for an engine with more than one (fx's providers, Gemini's key or Google): Settings shows a button each. */
  methods: v.optional(v.array(v.object({ id: v.string(), label: v.string() }))),
  /** The engine's desktop app is on that computer (runner/apps.ts): a sign-in there is usually the one its CLI takes. */
  app: v.optional(v.object({ name: v.string() })),
});
/** An engine's plan limits, as it reports them (lib/usage.ts, PlanLimits). */
export const vPlanLimits = v.object({
  windows: v.array(v.object({
    id: v.string(),
    label: v.string(),
    usedPercent: v.number(),
    resetsAt: v.optional(v.number()),
    minutes: v.optional(v.number()),
  })),
  plan: v.optional(v.string()),
  at: v.number(),
});
/** The engine refused a turn for its plan's limit: when, and what it said (lib/usage.ts, LimitHit). */
export const vLimitHit = v.object({ at: v.number(), message: v.string() });
/** How much model a piece of work gets (lib/routing.ts). */
export const vTier = v.union(v.literal("quick"), v.literal("standard"), v.literal("deep"));
/** Perry's own pick for a job or task, made with its tools: a tier, or a model and level (lib/routing.ts, PerryPick). */
export const vPerryPick = v.object({ tier: v.optional(vTier), engine: v.optional(vEngine), model: v.optional(v.string()), effort: v.optional(v.string()) });
/** Where work was moved from because that engine had no room, and why (lib/routing.ts, Moved). */
export const vMoved = v.object({ engine: vEngine, model: v.optional(v.string()), why: v.string() });
/** The engine, model and thinking level a run was given, who chose them, and why (lib/routing.ts, Choice). */
export const vRoute = v.object({
  engine: vEngine,
  model: v.optional(v.string()),
  effort: v.optional(v.string()),
  tier: vTier,
  by: v.union(v.literal("owner"), v.literal("perry"), v.literal("auto")),
  why: v.string(),
  movedFrom: v.optional(vMoved),
  /** The run continued after a usage limit, on another engine or after its reset. */
  retried: v.optional(v.boolean()),
});
/** Work waiting for an engine's plan to reset: until when, and why. */
export const vWaiting = v.object({ until: v.number(), why: v.string() });
/**
 * Where an engine's update from Settings is (engineUpdates.ts): asked for,
 * picked up and waiting for that engine's replies to end, running, and then
 * done, failed, or left to the owner because it needs admin rights.
 */
export const vEngineUpdateStatus = v.union(
  v.literal("queued"), v.literal("waiting"), v.literal("running"), v.literal("done"), v.literal("error"), v.literal("elevate"),
);
/** A sign-in or sign-out the owner asked for from Settings, until the runner has done it. */
export const vEngineAuth = v.object({
  id: v.number(),
  kind: v.union(v.literal("login"), v.literal("logout")),
  /** Which way in, for an engine that has more than one (Antigravity: gemini-api-key or oauth-personal). */
  method: v.optional(v.string()),
  status: v.union(v.literal("queued"), v.literal("running"), v.literal("done"), v.literal("error")),
  interaction: v.optional(vLoginInteraction),
  /** A code the owner pasted for a sign-in that waits for one (engines.submitAuthCode), until the runner takes it. */
  code: v.optional(v.string()),
  error: v.optional(v.string()),
});

/** How a worker ended (lib/worker-webhook.ts WORKER_OUTCOMES), and with running, its state. */
export const vWorkerOutcome = v.union(v.literal("done"), v.literal("failed"), v.literal("lost"), v.literal("stopped"));
const vWorkerState = v.union(v.literal("running"), v.literal("done"), v.literal("failed"), v.literal("lost"), v.literal("stopped"));

export const vWeeklyPolicy = v.object({
  purpose: v.string(), folder: v.string(), calendarAccount: v.string(), mailAccount: v.string(), recipient: v.string(),
  weekday: v.number(), clock: v.string(), endsAt: v.number(), maxRuns: v.number(),
  maxTokens: v.number(), maxSpend: v.number(), currency: v.union(v.literal("USD"), v.literal("EUR"), v.literal("INR")),
});

/**
 * Assistant is single-owner, so there is no users table. The owner is identified by
 * channel plus external id, checked against an env allowlist on every inbound
 * message. Everything below is scoped to that one owner.
 */
export default defineSchema({
  /** One owner. At most 28 local dates, one 24-bit mask per signal, and a fixed vocabulary of notice sources. */
  rhythm: defineTable({
    disabled: v.optional(v.boolean()),
    start: v.optional(v.string()), stop: v.optional(v.string()),
    days: v.array(v.object({
      date: v.number(), dashboard: v.number(), pet: v.number(), phone: v.number(), busy: v.number(),
      brief: v.number(), opened: v.number(), acted: v.number(),
    })),
    asked: v.optional(v.boolean()),
    offer: v.optional(v.object({ id: v.id("sent"), start: v.string(), end: v.string() })),
    tastes: v.array(v.object({
      kind: vNoticeClass, source: v.string(), at: v.number(),
      opened: v.number(), acted: v.number(), snoozed: v.number(), dismissed: v.number(), dismissals: v.number(),
      change: v.optional(v.union(v.literal("less"), v.literal("first"), v.literal("keep"))),
      explanation: v.optional(v.id("sent")),
    })),
  }),

  // Local only. Mail is never persisted. A new consent token invalidates any in-flight sample.
  writing: defineTable({
    learnAnswers: v.optional(v.boolean()),
    learnWords: v.optional(v.boolean()),
    /** Off keeps the notes and words for editing but stops using them. */
    useStyle: v.optional(v.boolean()),
    useWords: v.optional(v.boolean()),
    consent: v.optional(v.string()),
    sampling: v.optional(v.boolean()),
    sampleFailed: v.optional(v.boolean()),
    mailStyle: v.optional(v.array(v.string())),
    style: v.optional(v.array(v.string())),
    words: v.optional(v.array(v.string())),
    learned: v.optional(v.array(v.string())),
    excluded: v.optional(v.array(v.string())),
    reactions: v.optional(v.array(v.object({ id: v.string(), at: v.number(), signal: v.string() }))),
  }),
  /**
   * An external worker a chat started (workers.ts): registered, then supervised by `perry worker run`, or trusted to run
   * `perry notify` itself. Rows from before supervision have no state: running until their event, lost at expiry.
   */
  workers: defineTable({
    eventId: v.string(), tokenHash: v.string(), name: v.string(), result: v.string(),
    ask: v.optional(v.string()), origin: v.optional(v.id("conversations")),
    expiresAt: v.number(), createdAt: v.number(),
    engine: v.optional(v.string()),
    state: v.optional(vWorkerState),
    /**
     * The computer it runs on (os.hostname(), and the sync device id of the Perry its supervisor reports to, unset
     * unsynced), the supervisor's pid there and the worker's own. Only the computer it runs on checks the pid.
     */
    host: v.optional(v.string()), device: v.optional(v.string()), pid: v.optional(v.number()), childPid: v.optional(v.number()),
    startedAt: v.optional(v.number()), heartbeatAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()), exitCode: v.optional(v.number()), signal: v.optional(v.string()),
  }).index("by_token", ["tokenHash"]).index("by_event", ["eventId"]).index("by_origin", ["origin", "createdAt"]).index("by_state", ["state"]),
  /**
   * A child's completion on its way to its parent chat: saved first, idempotent by eventId, then admitted there as a turn,
   * retried until it is (pending, then queued). Rows from before that were admitted with their turn and have no state.
   */
  workerEvents: defineTable({
    eventId: v.string(), fingerprint: v.string(), name: v.string(), result: v.string(),
    conversationId: v.optional(v.id("conversations")), turnId: v.optional(v.id("codexTurns")), receivedAt: v.number(),
    state: v.optional(v.union(v.literal("pending"), v.literal("queued"))),
    outcome: v.optional(vWorkerOutcome),
    origin: v.optional(v.id("conversations")),
    /**
     * The parent's prompt and its Activity label. The prompt is kept until the run it was admitted as is answered
     * (tasks.settleHandoffs): one stopped or failed there is sent on when that chat is deleted (workers.reroute).
     */
    prompt: v.optional(v.string()), label: v.optional(v.string()),
    /** The run it was admitted as (queued): a turn of its own, or a steer into the parent's running one. */
    runId: v.optional(v.id("runs")),
    tries: v.optional(v.number()), queuedAt: v.optional(v.number()),
    /** When its scheduled retry runs (a full queue, an unavailable chat); unset while paused, which resume retries. */
    retryAt: v.optional(v.number()),
    /** In Needs you since then: not admitted within WORKER_ESCALATE_MS, or its chat was deleted. Dismissed at seenAt. */
    escalatedAt: v.optional(v.number()), escalation: v.optional(v.string()), seenAt: v.optional(v.number()),
  }).index("by_event", ["eventId"]).index("by_state", ["state", "receivedAt"]).index("by_escalated", ["escalatedAt"]).index("by_run", ["runId"])
    .index("by_conversation", ["conversationId"]),
  interactiveAnswers: defineTable({
    conversationId: v.id("conversations"), requestId: v.string(), creationHash: v.string(), schemaVersion: v.literal(1), revision: v.number(),
    definition: v.string(), values: v.string(), previous: v.optional(v.string()), lastRequest: v.optional(v.string()), lastHash: v.optional(v.string()),
    answeredAt: v.optional(v.number()),
    createdAt: v.number(), updatedAt: v.number(), lastTurnAt: v.number(), generationRunId: v.id("runs"), firstRenderedAt: v.optional(v.number()),
    revisions: v.number(), saves: v.number(), conflicts: v.number(), restorations: v.number(), errors: v.number(),
  }).index("by_conversation", ["conversationId"]),
  interactiveSources: defineTable({
    conversationId: v.id("conversations"), label: v.string(), url: v.optional(v.string()), fetchedAt: v.string(),
  }).index("by_conversation", ["conversationId"]),
  /**
   * Exactly one row, describing this install and who owns it.
   *
   * The owner used to be an environment variable, which meant claiming your own
   * Assistant took a trip back to a terminal. It lives here instead so the whole
   * flow is: run setup, send the code to your bot, done. One install, one
   * owner, and the owner is whoever answered the code first.
   */
  installation: defineTable({
    /** When the owner last asked from Settings → Engines for every plan's limits to be read again (usage.requestRefresh). */
    usageRefreshAt: v.optional(v.number()),
    /**
     * Settled chats (settle.ts): after how many idle days a chat settles by itself (unset: 7, T3 Code's default; null: never),
     * after how many days settled it is deleted for good (unset or null: never), and what the last clean-up deleted.
     */
    autoSettleDays: v.optional(v.union(v.number(), v.null())),
    deleteSettledDays: v.optional(v.union(v.number(), v.null())),
    settledCleanup: v.optional(v.object({ at: v.number(), chats: v.number(), bytes: v.number() })),
    /**
     * "undone" once the owner moved memories back out of pages (pages.undoMigration, `perry brain move-back`):
     * Perry then no longer moves them in when it starts, until `perry brain move-in`.
     */
    memoriesInPages: v.optional(v.literal("undone")),
    /**
     * The sentence model Brain's lines are embedded with (lib/embed.ts), and while they are being embedded again
     * with a new one, the model before, which search by meaning also uses until every line has the new one's.
     */
    embeddedWith: v.optional(v.string()),
    embeddedBefore: v.optional(v.string()),
    /**
     * Brain's lines being embedded with the model in use (memories.embedMissing), for the dashboard's progress: how many
     * current lines there were to do when it started, how many are done, and when it started and finished. Kept in the
     * row, so a stop part-way resumes and the count goes on from where it was.
     */
    reembedding: v.optional(v.object({ model: v.string(), total: v.number(), done: v.number(), startedAt: v.number(), finishedAt: v.optional(v.number()) })),
    /** When the newest line read for who it mentions was stored (pages.indexMentions): each start reads what was stored since. */
    mentionsAt: v.optional(v.number()),
    /** Every line's mentions are kept (pages.indexMentions has read them all once): People and the map read the mentions index alone. */
    mentionsKept: v.optional(v.boolean()),
    /** When Brain was last looked over for duplicates to propose merging (compaction.review). */
    brainReviewedAt: v.optional(v.number()),
    /** After how many days unused a line of Brain is archived (archive.ts); 0 never. Unset: 90. */
    archiveAfterDays: v.optional(v.number()),
    /** When the archive began keeping when lines are used: no line counts as unused from before it (archive.run). */
    archiveSince: v.optional(v.number()),
    /** Older versions kept here where the archive's pass had stopped. Now a pass goes through in one go (archive.run). */
    archiveCursor: v.optional(v.number()),
    /**
     * How far the Library's fill from the chats has read (library.backfill): the creation times of the last chat file and
     * the last Library item it read, by which version of it. Each start reads what was made since.
     */
    libraryFill: v.optional(v.object({ version: v.number(), files: v.number(), items: v.number() })),
    ownerChannel: v.optional(vChannel),
    ownerExternalId: v.optional(v.string()),
    ownerName: v.optional(v.string()),
    /** Cleared the moment it is used. Null once claimed. */
    pairingCode: v.optional(v.string()),
    pairingExpiresAt: v.optional(v.number()),
    claimedAt: v.optional(v.number()),
    /** The owner's IANA timezone, reported by the dashboard. Jobs run on it. */
    timezone: v.optional(v.string()),
    /** False stops approval requests going to the owner on Telegram. Unset means on. */
    telegramApprovals: v.optional(v.boolean()),
    /** The owner on WhatsApp: their chat's JID, once linked and claimed (whatsapp.ts). */
    whatsappOwner: v.optional(v.string()),
    /** Where proactive messages go when both apps are paired. Unset: Telegram, then WhatsApp. */
    homeChannel: v.optional(vMessenger),
    /** The access a new chat starts with. Unset means supervised. */
    defaultAccess: v.optional(vAccess),
    /** File outside status reports on their intended Brain pages. Off until the owner opts in. */
    fileOutsideCheckpoints: v.optional(v.boolean()),
    /** Only generate follow-ups for replies since the latest opt-in. */
    suggestSince: v.optional(v.number()),
    /**
     * The engine Perry uses unless a chat or job picks another, as the owner
     * chose it in `perry setup`, on the welcome page or in Settings → Engines
     * & usage. Unset, Perry asks for one rather than starting a turn.
     */
    defaultEngine: v.optional(vEngine),
    /**
     * The engine for chats with other people and the work that reads without
     * shell or files (the heartbeat, preparation), chosen among the engines
     * that can be locked down (Settings → Engines). Unset, the default engine
     * serves when it can be locked down; otherwise Perry asks, and picks none.
     */
    guestEngine: v.optional(vEngine),
    /**
     * Not chosen yet: Perry asks for the default engine before any turn. An
     * install from before it asked (neither this nor defaultEngine) is set to
     * this when the server starts (installation.ensure): nothing is picked
     * for it, and what it already ran is kept on the engine it ran on.
     */
    askEngine: v.optional(v.boolean()),
    /**
     * Why chats with other people get no reply: no engine that can be locked
     * down for them is chosen, signed in, or has room (brain.ts, guest turns). Said to
     * the owner once, when it starts; cleared once one can run again.
     */
    guestsStuck: v.optional(v.object({ why: v.string(), at: v.number() })),
    /** When Perry's own messages wait instead of reaching the phone, as HH:MM in the owner's timezone (notify.ts). Unset: never. */
    quietHours: v.optional(v.object({ start: v.string(), end: v.string() })),
    /** How many of Perry's own messages may reach the phone in a day; the rest wait for tomorrow. Unset: no limit. */
    dailyLimit: v.optional(v.number()),
    /** When every computer was last seen, for an outage the owner was told of (computerHealth.ts); cleared when one is back. */
    offlineSince: v.optional(v.number()),
    /** Engines the owner relies on that are signed out on every computer that has them, and since when (engineHealth.ts); cleared once one is signed in. */
    engineOutSince: v.optional(v.record(v.string(), v.number())),
    /** When the daily brief goes, as HH:MM in the owner's timezone (brief.ts). Unset: usual start, falling back to 08:00. */
    briefAt: v.optional(v.string()),
    /** The day (YYYY-MM-DD, the owner's) a brief was last sent or let go, so there is one a day. */
    briefDay: v.optional(v.string()),
    /** Monday ending the most recent week considered for a recap, in the owner's timezone. */
    recapWeek: v.optional(v.string()),
    /** Which of Perry's own notices may speak (lib/notices.ts); a class left out is on. */
    notices: v.optional(vNotices),
    /** True lets an urgent notice (and an approval or question) through quiet hours: "important only". Unset: quiet hours hold everything. */
    quietImportant: v.optional(v.boolean()),
    /** The desktop character. Voice defaults apply only on the computer running Perry. */
    petOutfits: v.optional(v.boolean()),
    petReactions: v.optional(v.boolean()),
    petSounds: v.optional(v.boolean()),
    petSend: v.optional(v.boolean()),
    /** False when the owner turned off Perry looking at the screen on his own (screen.ts). Unset: on. */
    pointColor: v.optional(v.string()),
    pointSize: v.optional(v.number()),
    screenLook: v.optional(v.boolean()),
    screenRevision: v.optional(v.number()),
    mouseSpeed: v.optional(v.union(v.literal("slow"), v.literal("normal"), v.literal("instant"))),
    /** For new desktop tool captures only. Unset means Off. */
    screenshotRetention: v.optional(vScreenshotRetention),
    desktopCountdown: v.optional(v.number()),
    /** False once the owner turned off the pet's heads-up as a calendar meeting starts (meetings.ts). */
    meetingHeadsUp: v.optional(v.boolean()),
    /** False once the owner turned off the pet asking when an app starts using the microphone (pet/listen.js). */
    meetingNotice: v.optional(v.boolean()),
    meetingSpeech: v.optional(v.object({ provider: v.union(v.literal("local"), v.literal("groq")), model: v.union(v.literal("small"), v.literal("large-v3-turbo")), language: v.string(), vocabulary: v.string() })),
    /** The engine that writes calls up (Settings → Meetings); unset follows defaultEngine. Busy or out, the next one able does (runner). */
    meetingEngine: v.optional(vEngine),
    /** False once the owner turned off remembering voices (Settings → Meetings); unset: on. The voices themselves stay in ~/.perry/voices on this computer (pet/voices.js), never here. */
    meetingVoiceMemory: v.optional(v.boolean()),
    /** False while the owner has paused learning in People. */
    learnPeople: v.optional(v.boolean()),
    /** Note templates the owner wrote, beside the built-in ones (convex/lib/meetings.ts). */
    meetingTemplates: v.optional(v.array(v.object({ id: v.string(), label: v.string(), guidance: v.string() }))),
    meetingCalendar: v.optional(v.object({ at: v.number(), sources: v.array(v.string()), error: v.optional(v.string()) })),
    /** When the owner last wrote to Perry anywhere, so what goes unanswered can be told apart. */
    ownerWroteAt: v.optional(v.number()),
    /** False stops Perry updating himself at night (updates.ts). Unset means on. */
    autoUpdate: v.optional(v.boolean()),
    /** False when the owner turned off waking the computer for jobs and reminders (wake.ts). Unset: on. */
    wake: v.optional(v.boolean()),
    /** The wake timer the server last set, or why it could not, and whether it is keeping the computer awake (server/wake.ts). */
    wakeState: v.optional(v.object({
      at: v.optional(v.number()),
      what: v.optional(v.string()),
      error: v.optional(v.string()),
      awake: v.optional(v.boolean()),
      checkedAt: v.number(),
    })),
    /** Keyboard shortcuts the owner changed, by id (lib/shortcuts.ts), as Electron accelerators. The rest are the defaults. */
    shortcuts: v.optional(v.record(v.string(), v.string())),
    /**
     * Getting to know each other. A new install starts "pending" and opens on
     * the dashboard's welcome page; unset is an install from before, offered it
     * rather than sent to it.
     */
    onboarding: v.optional(v.union(v.literal("pending"), v.literal("done"), v.literal("skipped"))),
    /**
     * The "Get started" checklist in the sidebar, after the welcome page: set when the page ends (never on an install
     * from before it, which is not nagged), dismissed by the owner. `appConnected` is a Composio app connected there,
     * which is the one checklist item the other data does not show.
     */
    getStarted: v.optional(v.object({ startedAt: v.number(), dismissed: v.optional(v.boolean()), appConnected: v.optional(v.boolean()) })),
    /**
     * Pause Perry (pause.ts): while set, nothing starts (turns, schedules,
     * watches, the heartbeat, events, background tasks) and what was running
     * was stopped. When, and where the owner paused it.
     */
    paused: v.optional(v.object({ at: v.number(), by: vPauseSource })),
    createdAt: v.number(),
  }),

  /**
   * Who the owner is (USER.md) and who the assistant is (its name and
   * personality). Append-only: the newest row of a kind is current and the
   * older ones are its history, so any version can be restored. Written by
   * the welcome page, the About you page, the assistant when told something
   * lasting, and the nightly jobs.
   */
  persona: defineTable({
    kind: v.union(v.literal("user"), v.literal("identity")),
    /** USER.md, as Markdown. */
    text: v.optional(v.string()),
    /** The assistant's name and a line or two of personality. */
    name: v.optional(v.string()),
    personality: v.optional(v.string()),
    by: v.union(v.literal("owner"), v.literal("assistant"), v.literal("job")),
    /** Saved as the owner typed on the About you page; their next save within a few minutes takes its place (persona.ts). */
    typing: v.optional(v.boolean()),
    createdAt: v.number(),
  }).index("by_kind", ["kind", "createdAt"]),

  /**
   * Work Assistant has been asked to do, borrowed from OpenMuse's task model.
   *
   * A task is the unit that survives the conversation: the agent writes a plan
   * into it, ticks steps off as it goes, and the dashboard renders progress
   * without anyone having to scroll back through chat.
   */
  tasks: defineTable({
    /** The computer it was asked to run on (queue_task's computer, computers.ts); unset, where its chat's turns go. */
    runnerId: v.optional(v.id("runners")),
    requestKey: v.optional(v.string()),
    title: v.string(),
    prompt: v.string(),
    projectId: v.optional(v.id("projects")),
    dependsOn: v.optional(v.array(v.id("tasks"))),
    status: v.union(
      v.literal("queued"),
      v.literal("running"),
      v.literal("blocked"),
      v.literal("done"),
      v.literal("failed"),
      v.literal("cancelled"),
    ),
    goalId: v.optional(v.id("goals")),
    /** Work Perry chose itself. Task status owns execution; this receipt owns deduplication and later checks. */
    initiative: v.optional(v.object({
      key: v.string(),
      reason: v.string(),
      sources: v.array(v.string()),
      startedBy: v.id("codexTurns"),
      attempts: v.array(v.number()),
      nextCheckAt: v.number(),
      closedAt: v.optional(v.number()),
      ownerDirectedAt: v.optional(v.number()),
    })),
    /** Where it was asked for: its question and result go back there (tasks.ts). Unset: the owner's messaging app. */
    origin: v.optional(v.id("conversations")),
    /** When its brief was written, or it was worked on, in a turn that had read something from outside (codexTurns.outsideAt): its later turns start so too (work.markOf). */
    outsideAt: v.optional(v.number()),
    /** Exact run that most recently created/updated a tracked plan, supplied by the authenticated turn. */
    originRunId: v.optional(v.id("runs")),
    /** A delivered result whose checklist was not confirmed; never authorizes work or completes prerequisites. */
    completion: v.optional(v.object({ version: v.string(), runId: v.id("runs"), turnId: v.id("codexTurns"), createdAt: v.number() })),
    /** The chat a background task works in, a turn at a time. Unset for a task only tracked in a chat (start_task). */
    conversationId: v.optional(v.id("conversations")),
    /** Turns it has taken, against tasks.MAX_TURNS. */
    turns: v.optional(v.number()),
    /** The owner's answer to its question, for its next turn. */
    answer: v.optional(v.string()),
    /** Owner update receipts only; codexSteers/codexTurns own delivery and acknowledgement. */
    steering: v.optional(v.array(v.object({
      requestId: v.string(), text: v.string(), createdAt: v.number(),
      deliveryId: v.union(v.id("codexSteers"), v.id("codexTurns")),
    }))),
    /** The agent's own checklist. Rewritten wholesale by `plan`. */
    plan: v.array(
      v.object({
        title: v.string(),
        status: v.union(
          v.literal("pending"),
          v.literal("active"),
          v.literal("done"),
          v.literal("skipped"),
        ),
        note: v.optional(v.string()),
      }),
    ),
    /** What it needs from the owner, when status is blocked. */
    question: v.optional(v.string()),
    /** One question generation; answers and snoozes invalidate every older phone control. */
    decision: v.optional(v.object({
      version: v.string(), dueAt: v.number(), attempts: v.number(), deliveryId: v.optional(v.id("sent")),
      reviewedAt: v.optional(v.number()), reason: v.optional(v.string()), stoppedAt: v.optional(v.number()),
      snoozedUntil: v.optional(v.number()),
    })),
    expiredApprovalId: v.optional(v.id("approvals")),
    approvalRecheck: v.optional(v.boolean()),
    result: v.optional(v.string()),
    error: v.optional(v.string()),
    /** When the owner dismissed its failure from Needs you. */
    seenAt: v.optional(v.number()),
    /** Perry's pick of tier, model or thinking level for it (queue_task); unset, the tier's rule picks (lib/routing.ts). */
    pick: v.optional(vPerryPick),
    /** What its last turn was routed to, and why. */
    route: v.optional(vRoute),
    /** The engine and model its last turn actually ran on, as its computer reported them (issue #345); no model: the engine's default. */
    ran: v.optional(v.object({ engine: vEngine, model: v.optional(v.string()), at: v.number() })),
    /** Waiting for an engine's plan to reset before its next turn; it is queued meanwhile. */
    waiting: v.optional(vWaiting),
    /** A limit stopped it and Perry is getting it going again: told once, cleared when a turn goes through. */
    recovery: v.optional(v.object({ at: v.number(), tries: v.number() })),
    /** The outcome last reported (its status and words, hashed): a later turn in its chat that ends the same way does not report it again. */
    reported: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_decision_due", ["status", "decision.dueAt"])
    .index("by_decision_version", ["decision.version"])
    .index("by_expired_approval", ["expiredApprovalId"])
    .index("by_origin", ["origin", "updatedAt"])
    .index("by_origin_run", ["originRunId"])
    .index("by_conversation", ["conversationId"])
    .index("by_initiative", ["initiative.key"])
    .index("by_goal", ["goalId"])
    .index("by_request", ["requestKey"])
    .index("by_updated", ["updatedAt"]),

  /**
   * A background task's outcome on its way back to the chat that queued it
   * (issue #271): sibling results share a delivery run, which joins the parent's
   * running turn when supported. Finalization acknowledges the exact run;
   * repeated delivery failures wait for the agent without notifying the owner.
   */
  taskHandoffs: defineTable({
    taskId: v.id("tasks"),
    /** The chat that queued the task: Perry's turn there reads it. */
    conversationId: v.id("conversations"),
    outcome: v.union(v.literal("done"), v.literal("blocked"), v.literal("failed"), v.literal("waiting"), v.literal("result-ready")),
    /** Saved outcome text, retained for older handoffs and inspection. */
    notice: v.string(),
    /** The child's original words, retained even when its task is resumed. */
    report: v.optional(v.string()),
    decisionVersion: v.optional(v.string()),
    completionVersion: v.optional(v.string()),
    /** What its turn is listed as in Activity, and found by. */
    label: v.string(),
    state: v.union(v.literal("pending"), v.literal("answered"), v.literal("waiting"), v.literal("fallback"), v.literal("superseded")),
    tries: v.number(),
    triedAt: v.optional(v.number()),
    /** Exact delivery run, shared by siblings batched into the same turn or steer. */
    runId: v.optional(v.id("runs")),
    createdAt: v.number(),
    settledAt: v.optional(v.number()),
    /** In Needs you since then: its delivery failed HANDOFF_TRIES times, or went to the main chat for a deleted parent. */
    escalatedAt: v.optional(v.number()),
    seenAt: v.optional(v.number()),
  })
    .index("by_task", ["taskId"])
    .index("by_run", ["runId"])
    .index("by_conversation_state", ["conversationId", "state"])
    .index("by_state", ["state"])
    .index("by_escalated", ["escalatedAt"]),

  /**
   * The owner's own to-do list: things they mean to do, where tasks are work
   * Perry does. The desktop pet shows it and speaks up as each comes due; away
   * from the computer, the reminder goes to their messaging app. See todos.ts.
   */
  todos: defineTable({
    title: v.string(),
    /** When it is due. Unset: some time, with no reminder. */
    dueAt: v.optional(v.number()),
    /** A cron schedule in the owner's timezone; ticking it off makes the next one. */
    repeat: v.optional(v.string()),
    doneAt: v.optional(v.number()),
    by: v.union(v.literal("owner"), v.literal("assistant")),
    /** Reminders sent to the owner's phone for this due time, and when the next one is. */
    nagged: v.optional(v.number()),
    nextNagAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_done", ["doneAt"])
    .index("by_next_nag", ["nextNagAt"]),

  /**
   * Perry asking the desktop pet for an action during a chat
   * (screen.ts): asked, then done with where the pet saved it, or failed.
   * With pets on several computers, the one the owner was last at is asked.
   */
  screenLooks: defineTable({
    kept: v.optional(v.boolean()),
    expiresAt: v.optional(v.number()),
    attachmentId: v.optional(v.id("chatAttachments")),
    teach: v.optional(v.boolean()),
    generation: v.optional(v.number()),
    turnId: v.optional(v.id("codexTurns")),
    revision: v.optional(v.number()),
    approvalId: v.optional(v.id("approvals")),
    action: v.optional(v.string()),
    parameters: v.optional(v.string()),
    claimed: v.optional(v.boolean()),
    countdown: v.optional(v.object({
      description: v.string(), seconds: v.number(), token: v.optional(v.string()), shownAt: v.optional(v.number()),
    })),
    result: v.optional(v.string()),
    conversationId: v.id("conversations"),
    which: v.union(v.literal("window"), v.literal("screen")),
    why: v.string(),
    status: v.union(v.literal("asked"), v.literal("done"), v.literal("failed")),
    path: v.optional(v.string()),
    name: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    /** The pet asked: one on another computer, or none for the one on Perry's own. */
    device: v.optional(v.id("petDevices")),
  }).index("by_status", ["status", "createdAt"]).index("by_turn", ["turnId"])
    .index("by_capture", ["action", "kept", "path"]).index("by_path", ["path"]),

  /**
   * A row per desktop pet: when it last checked in, and when the owner last
   * touched the computer it runs on. While they are at any of them,
   * reminders are the pets' to give; otherwise they go to the phone. `device`
   * is a pet on another computer; the one on Perry's own computer has none.
   */
  petPresence: defineTable({
    /** A live pet renderer with the native desktop bridge. */
    desktop: v.optional(vDesktop),
    desktopUI: v.optional(v.object({
      turnId: v.id("codexTurns"), revision: v.number(), apps: v.array(v.string()), composer: v.boolean(),
      targets: v.array(v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number(), verb: v.string() })),
    })),
    device: v.optional(v.id("petDevices")),
    /** The owner is talking to it, until about then: an update waits. */
    talkingUntil: v.optional(v.number()),
    /** The owner is on a call or recording a meeting at this computer, until about then; the pet renews it while it lasts (todos.calling). */
    callingUntil: v.optional(v.number()),
    seenAt: v.number(),
    activeAt: v.number(),
    /** The pet's change stream is open (app/api/backend/events): it is running for as long as that holds, with no check-ins (convex/lib/petLiveness.ts). */
    linked: v.optional(v.boolean()),
    /** When its last stream closed: a report from before that is not a pet still running (convex/lib/petLiveness.ts). */
    stoppedAt: v.optional(v.number()),
    /** At its last report the owner had touched the computer within PET_ACTIVE_MS; a linked pet says so again only when that changes. */
    active: v.optional(v.boolean()),
    /** The Talk hotkey the pet holds, or why it could not take the one asked for (another app has it). */
    hotkey: v.optional(v.string()),
    hotkeyError: v.optional(v.string()),
    /** Why the Talk keys can only be tapped, where holding them does not work (convex/lib/shortcuts.ts, holdProblem). */
    hotkeyHold: v.optional(v.string()),
    /** The same for his other global shortcuts, by shortcut id (convex/lib/shortcuts.ts): Look. */
    keys: v.optional(v.record(v.string(), v.object({ hotkey: v.optional(v.string()), error: v.optional(v.string()) }))),
    /** What the desktop app on that computer has been allowed by the system, by permission (pet:permissions): the dashboard's Get started checklist reads it. */
    permissions: v.optional(v.record(v.string(), v.boolean())),
  }),

  /**
   * A device paired with Perry: a desktop pet on another of the owner's
   * computers (Settings → Desktop pet, pet.ts), or a phone or desktop app
   * (Settings → Devices, devices.ts). It calls Perry with a key of its own,
   * made for it as it paired, which opens only what its kind may
   * (server/devices.ts); removing it here is what takes that away. Only the
   * key's hash is kept: the key itself is on that device alone.
   */
  petDevices: defineTable({
    /** Opt-in for this pairing. Only an opaque wake-up id crosses the change stream. */
    phoneUse: v.optional(v.object({
      platform: v.union(v.literal("android"), v.literal("ios")),
      generation: v.string(), frameHash: v.optional(v.string()), request: v.optional(v.string()),
    })),
    name: v.string(),
    /** What it is; missing on rows paired before phones and desktop apps, which are all pets. */
    kind: v.optional(v.union(v.literal("pet"), v.literal("phone"), v.literal("desktop"))),
    /** "ios", "android", "darwin", "win32", "linux": as the device reports it. */
    platform: v.optional(v.string()),
    /** The app's version, as it last reported it. */
    appVersion: v.optional(v.string()),
    /** The app's own id for this install: pairing again with the same one replaces this row instead of adding another. */
    installId: v.optional(v.string()),
    /** The pairing's request id with its code, hashed: the same pairing asked again (its answer lost) gets a key, not "code used" (devices.ts). */
    pairRequest: v.optional(v.string()),
    keyHash: v.string(),
    pairedAt: v.number(),
    /** When it last called in (devices:checkIn), for the list in Settings. */
    lastSeenAt: v.optional(v.number()),
    /** Which notifications this device takes (convex/push.ts); a missing field means the default, on. */
    notify: v.optional(v.object({
      approvals: v.optional(v.boolean()),
      questions: v.optional(v.boolean()),
      replies: v.optional(v.boolean()),
      todos: v.optional(v.boolean()),
      meetings: v.optional(v.boolean()),
      /** Perry can't work until the owner acts: an engine signed out, a computer offline (notify.notice, class "health"). */
      health: v.optional(v.boolean()),
      /** A problem fixed, or a long task finished (notify.notice, class "news"). */
      news: v.optional(v.boolean()),
      /** A meeting moved or cancelled, and what to follow up after one (class "headsUp"). */
      headsUps: v.optional(v.boolean()),
      /** The daily brief (class "brief"). */
      briefs: v.optional(v.boolean()),
      /** Show what was said in the notification; off shows only that something happened. */
      previews: v.optional(v.boolean()),
      /** Keep escalating to Telegram and WhatsApp as well, instead of the phone alone. */
      alsoChannels: v.optional(v.boolean()),
    })),
    /** The pet on a synced computer itself (server/sync): that computer's id. It has no key and cannot be removed. */
    host: v.optional(v.string()),
    /** The phone's iroh public key: who it is when it reaches Perry from anywhere (anywhere.ts). Unset, it can't come that way. */
    endpoint: v.optional(v.string()),
  }).index("by_key_hash", ["keyHash"]).index("by_install", ["installId"]),

  /**
   * One row: reaching this computer's Perry from anywhere (anywhere.ts, server/anywhere.ts). Never synced
   * (server/sync/core.ts, LOCAL_TABLES): `key` is who this computer is, and two computers with one key would be taken
   * for each other.
   */
  anywhere: defineTable({
    on: v.boolean(),
    /** The relays to use instead of iroh's public ones. */
    relays: v.optional(v.array(v.string())),
    /** This computer's private key, sealed like a saved credential (lib/credential-encryption.ts); made when first turned on. */
    key: v.optional(v.string()),
    /** Its public key, which phones dial. */
    endpoint: v.optional(v.string()),
    /** How the worker is doing while this is on; unset, it is starting. */
    state: v.optional(v.union(v.literal("on"), v.literal("problem"))),
    problem: v.optional(v.string()),
  }),

  /**
   * Where to send a paired phone's notifications: its Expo push token
   * (server/push.ts). Kept on the computer the phone registered with only
   * (server/sync/core.ts, LOCAL_TABLES), so synced computers never push the same
   * thing twice; a token whose device is gone is never sent to, and removing
   * the device deletes its tokens.
   */
  pushTokens: defineTable({
    device: v.id("petDevices"),
    /** Expo's push service (iPhone), or Firebase Cloud Messaging directly (an Android phone, server/fcm.ts). */
    provider: v.union(v.literal("expo"), v.literal("fcm")),
    token: v.string(),
    platform: v.string(),
    createdAt: v.number(),
    /** When Expo or Firebase last accepted a push for it. */
    lastOkAt: v.optional(v.number()),
    /** Failed sends in a row; reset when one gets through. */
    failures: v.number(),
  }).index("by_device", ["device"]).index("by_token", ["token"]),

  /**
   * What a phone's Live Activity for a running reply needs from this computer (convex/liveActivity.ts): one row a phone,
   * changed in place and deleted with the phone. `startToken`: the system's token for starting an activity by push (iOS 17.2
   * on), good for any chat. `follows`: the chat the owner last sent a message in from the phone, and `token` the system's
   * token for the activity shown for it, cleared when that ends. `away`: the app is not showing that chat. Local to the
   * computer the phone registered with, as the tokens above are.
   */
  liveActivities: defineTable({
    device: v.id("petDevices"),
    startToken: v.optional(v.string()),
    follows: v.optional(v.id("conversations")),
    token: v.optional(v.string()),
    away: v.optional(v.boolean()),
    /** When this computer started the activity by push, so the same reply is not started twice. */
    startedAt: v.optional(v.number()),
    /** When the last push was decided on, and what it said, so one saying the same is not sent again. */
    lastPushAt: v.optional(v.number()),
    lastSaid: v.optional(v.string()),
    /** A push is already waiting its turn. */
    scheduled: v.optional(v.boolean()),
  }).index("by_device", ["device"]).index("by_chat", ["follows"]),

  /**
   * One row: the pairing code last made in Settings → Desktop pet, good once
   * and for a few minutes (pet.ts). Only its hash is kept; too many wrong
   * codes tried while it is open close it.
   */
  petPairing: defineTable({
    codeHash: v.string(),
    expiresAt: v.number(),
    misses: v.number(),
    /** A code made for one kind of app (devices.pairStart) pairs only that kind; unset, any (the desktop pet's codes). */
    kind: v.optional(v.union(v.literal("phone"), v.literal("desktop"))),
  }),

  /**
   * One row: the pet being turned on or off from the dashboard (pet.ts), the
   * step it is on, and how it ended.
   */
  /** The first time the owner talked to the desktop pet, which the welcome page waits for. */
  petFirstWords: defineTable({ at: v.number() }),

  /** When the owner last saw "While you were away" on any screen: one row, so a summary read on one device isn't repeated on another (away.ts). */
  awaySeen: defineTable({ at: v.number() }),

  petSetup: defineTable({
    action: v.union(v.literal("on"), v.literal("off")),
    state: v.union(v.literal("working"), v.literal("failed"), v.literal("done")),
    step: v.optional(v.string()),
    error: v.optional(v.string()),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  }),

  /**
   * One row: Perry keeping himself up to date (updates.ts). What the last
   * check of his checkout found, an update asked for and not done yet, and
   * how the last one went, as `perry run`, which does them, reported it.
   */
  updates: defineTable({
    checkedAt: v.optional(v.number()),
    head: v.optional(v.string()),
    behind: v.optional(v.number()),
    latest: v.optional(v.object({ sha: v.string(), title: v.string() })),
    /** Why no update can be offered (changes of the owner's, no network, not a git checkout). */
    problem: v.optional(v.string()),
    downloading: v.optional(v.object({ id: v.string(), at: v.number() })),
    downloaded: v.optional(v.object({ sha: v.string(), at: v.number() })),
    /** The owner asked while Perry was busy: he updates once he isn't. */
    wantedAt: v.optional(v.number()),
    wantedTarget: v.optional(v.string()),
    /** Handed to `perry run` (update-request.json), which stops the dashboard's server to do it. */
    requested: v.optional(v.object({ id: v.string(), at: v.number(), by: vUpdateBy, target: v.optional(v.string()) })),
    /** The owner's day the night's update was last asked for, so it is asked once a night. */
    nightOf: v.optional(v.string()),
    last: v.optional(v.object({
      id: v.string(),
      by: vUpdateBy,
      at: v.number(),
      ok: v.boolean(),
      from: v.optional(v.string()),
      to: v.optional(v.string()),
      title: v.optional(v.string()),
      error: v.optional(v.string()),
      log: v.optional(v.string()),
    })),
  }),

  /**
   * One row: the page of the dashboard the pet last asked to open (pet.ts),
   * for a dashboard tab already open to take, or the pet to open itself.
   */
  petOpen: defineTable({
    request: v.string(),
    path: v.string(),
    at: v.number(),
    claimedAt: v.optional(v.number()),
  }),

  /**
   * An outcome the owner wants, with milestones. Slower moving than a task,
   * and a task can belong to one.
   */
  goals: defineTable({
    title: v.string(),
    description: v.optional(v.string()),
    status: v.union(
      v.literal("active"),
      v.literal("paused"),
      v.literal("done"),
    ),
    milestones: v.array(v.object({ title: v.string(), done: v.boolean() })),
    createdAt: v.number(),
    updatedAt: v.number(),
    /** Set aside by the owner from the Board: off it, kept as it was, and brought back with the same switch. */
    archivedAt: v.optional(v.number()),
  }).index("by_status", ["status"]),

  /**
   * A recurring check on a public page. The cron ticks these, and Assistant only
   * speaks up when the condition actually fires.
   */
  monitors: defineTable({
    title: v.string(),
    /** The chat it was set up in, where it reports (channels.ts). Unset: the owner's messaging channel. */
    origin: v.optional(v.id("conversations")),
    url: v.string(),
    condition: v.union(
      v.literal("change"),
      v.literal("contains"),
      v.literal("price_below"),
    ),
    value: v.optional(v.string()),
    intervalMinutes: v.number(),
    active: v.boolean(),
    /** Hash of the last body, for change detection. */
    lastFingerprint: v.optional(v.string()),
    lastCheckedAt: v.optional(v.number()),
    nextCheckAt: v.number(),
    lastObservation: v.optional(v.string()),
    firedAt: v.optional(v.number()),
    /** Whether a contains or price watch's condition held at the last check, so it fires when it starts holding, not on every check. */
    met: v.optional(v.boolean()),
    /** When the owner dismissed its last firing from Needs you. */
    seenAt: v.optional(v.number()),
    failures: v.number(),
    createdAt: v.number(),
  })
    .index("by_next_check", ["nextCheckAt"])
    .index("by_active", ["active"]),

  /**
   * A machine the owner has connected: their laptop, desktop or Mac.
   *
   * The runner dials out to Perry's server and holds an event stream; nothing
   * dials in to the runner. The one on Perry's own computer is connected by the
   * server as it starts; another machine reaches it over the owner's network
   * (say Tailscale) with a token made for it. Nothing has to be reachable from
   * the internet.
   */
  runners: defineTable({
    name: v.string(),
    token: v.string(),
    /** The synced computer this is the own runner of (server/sync); new chats there prefer it. */
    device: v.optional(v.string()),
    platform: v.optional(v.string()),
    hostname: v.optional(v.string()),
    workdir: v.optional(v.string()),
    /** Legacy: true meant nothing waited for the owner. `policy` replaces it and wins. */
    autoApprove: v.boolean(),
    /** ask: the owner decides; review: a Codex reviewer clears routine actions first; trust: run. */
    policy: v.optional(vPolicy),
    lastSeenAt: v.optional(v.number()),
    /** Latest check-in explicitly lists active turns; omitted by older runners. */
    turnHeartbeats: v.optional(v.boolean()),
    revoked: v.boolean(),
    /** Each engine on this computer, as its runner last reported it (engines.ts). */
    engines: v.optional(v.array(v.object({ ...vEngineStatus.fields, updatedAt: v.number() }))),
    /** Sign-ins and sign-outs asked for from Settings, by engine. */
    engineAuth: v.optional(v.record(v.string(), vEngineAuth)),
    /** How much of each engine's plan is used, by engine, as this computer last read it (usage.ts). */
    usage: v.optional(v.record(v.string(), v.object({ limits: v.optional(vPlanLimits), hit: v.optional(vLimitHit), unread: v.optional(vLimitHit) }))),
    /** When this computer last read any engine's plan limits (usage.ts report), for Settings → Engines's refresh. */
    usageReadAt: v.optional(v.number()),
    /**
     * Codex's state from before engines. Still written from Codex's entry in
     * `engines`, and read when a runner from before engines reports only these.
     * Codex credentials stay in the CLI's local store on this runner.
     */
    codexAvailable: v.optional(v.boolean()),
    codexAuthMode: v.optional(v.string()),
    codexPlanType: v.optional(v.string()),
    codexError: v.optional(v.string()),
    codexUpdatedAt: v.optional(v.number()),
    /** What `model/list` returned on this runner, for the chat model picker. */
    codexModels: v.optional(v.array(vCodexModel)),
    codexRequestId: v.optional(v.number()),
    codexRequestKind: v.optional(v.union(v.literal("login"), v.literal("logout"))),
    codexRequestStatus: v.optional(v.union(v.literal("queued"), v.literal("running"), v.literal("done"), v.literal("error"))),
    codexVerificationUrl: v.optional(v.string()),
    codexUserCode: v.optional(v.string()),
    codexRequestError: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_token", ["token"]),

  /**
   * An engine's CLI updated from Settings on one computer: asked for by the
   * owner, then run by that computer's runner once no reply is running on
   * that engine there (engineUpdates.ts). The last one for each engine on each
   * computer is kept, for Settings to say how it went.
   */
  engineUpdates: defineTable({
    runnerId: v.id("runners"),
    engine: vEngine,
    status: vEngineUpdateStatus,
    /** The command: what the runner runs, or, needing admin rights, what the owner runs instead. */
    command: v.optional(v.string()),
    /** Why it has not started yet: replies running on that engine there. */
    waitingFor: v.optional(v.string()),
    /** The version before, and after once it worked. */
    from: v.optional(v.string()),
    to: v.optional(v.string()),
    /** The end of what the command printed, as it runs. */
    output: v.optional(v.string()),
    error: v.optional(v.string()),
    requestedAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    /** Installing a CLI that isn't on that computer, into Perry's own folder for it (runner/versions.ts, installPlan). */
    install: v.optional(v.boolean()),
    /** Sign the engine in once the install is done (engines.setUp), so one tap installs and signs in. */
    signIn: v.optional(v.boolean()),
  }).index("by_runner_engine", ["runnerId", "engine"]),

  /**
   * Service keys, set from the dashboard instead of a terminal.
   *
   * Keys in .env.local need a terminal and a restart to change. These rows take
   * precedence over the matching variable there, so the dashboard can change
   * any of them while one set in .env.local keeps working.
   *
   * DASHBOARD_KEY deliberately stays an environment variable: it is the thing
   * that guards this table, and a lockout should be recoverable from a
   * terminal rather than not at all.
   */
  secrets: defineTable({
    name: v.string(),
    value: v.string(),
    updatedAt: v.number(),
  }).index("by_name", ["name"]),

  /**
   * The owner's own logins and secrets, for Perry to sign in to websites with
   * computer use. Kept here rather than in memory, which loads into every turn:
   * a value reaches a turn only when the agent asks for it with use_secret.
   * See vault.ts.
   */
  vault: defineTable({
    /** What it is for, as the owner would say it: "Netflix", "Wi-Fi". */
    label: v.string(),
    /** The site's address, so the agent enters it only there. */
    url: v.optional(v.string()),
    username: v.optional(v.string()),
    value: v.string(),
    note: v.optional(v.string()),
    /** Who saved it: the owner in Settings → Logins & secrets, or the agent from a chat. */
    by: v.union(v.literal("owner"), v.literal("assistant")),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
  }),

  /**
   * What internet_scroll has shown for a topic, so a repeat or scheduled run
   * returns only what is new (scroll.ts). One row per topic; its keys are capped
   * and a topic nobody scrolled for months is let go.
   */
  scrollSeen: defineTable({
    /** The topic as lib/scroll/index.ts topicKey names it. */
    topic: v.string(),
    /** Links (or the start of the text) of the posts shown, oldest first. */
    keys: v.array(v.string()),
    updatedAt: v.number(),
  }).index("by_topic", ["topic"]).index("by_updated", ["updatedAt"]),

  /**
   * One row per chat Assistant talks in. Holds the durable mode and the id of the
   * Agent component thread that carries the message history.
   */
  /**
   * The people and groups Perry may talk with besides the owner, on Telegram and WhatsApp
   * (contacts.ts), and the ones it knows of: WhatsApp's address book and groups, and whoever wrote.
   * Nobody is talked to until the owner allows them, once.
   */
  contacts: defineTable({
    // A People identity is never a messaging address or permission. A merge links
    // identities instead of destroying which meetings and mail belonged to each.
    channel: v.union(v.literal("telegram"), v.literal("whatsapp"), v.literal("people")),
    person: v.optional(v.object({
      email: v.optional(v.string()), aliases: v.array(v.string()),
      role: v.optional(v.string()), company: v.optional(v.string()), birthday: v.optional(v.string()),
      edited: v.optional(v.boolean()), sourceName: v.optional(v.string()),
      meetings: v.array(v.object({ id: v.id("meetings"), at: v.number() })),
      mail: v.array(v.object({ id: v.string(), thread: v.string(), subject: v.string(), at: v.number(), sent: v.boolean() })),
    })),
    /** Root for indexed reads, immediate parent for undoing a merge as a group. */
    mergedInto: v.optional(v.id("contacts")),
    linkedTo: v.optional(v.id("contacts")),
    personName: v.optional(v.string()),
    personSearch: v.optional(v.string()),
    /** The chat: a WhatsApp jid (person or group) or a Telegram chat id. */
    externalId: v.string(),
    kind: v.union(v.literal("person"), v.literal("group")),
    name: v.string(),
    /** How they are told apart, whatever name they give: a phone number, or a Telegram @username and id. */
    handle: v.optional(v.string()),
    /**
     * known: in the address book, never talked with. pending: asked the owner. allowed: Perry talks
     * with them. blocked: the owner said no; nothing they send reaches Perry.
     */
    status: v.union(v.literal("known"), v.literal("pending"), v.literal("allowed"), v.literal("blocked")),
    /** What the owner lets Perry know and share with them, in the owner's words. Nothing else of the owner's is. */
    brief: v.optional(v.string()),
    /** Messages that came while the owner was asked, answered once they allow it. */
    waiting: v.optional(v.array(v.object({ text: v.string(), from: v.string(), at: v.number() }))),
    /** When a chat with them last passed something on to the owner (tell_owner), for a limit per hour. */
    told: v.optional(v.array(v.number())),
    /**
     * A group's latest messages, for context when Perry is mentioned there, with the files they came with
     * while no turn has taken them: the next mention brings those along, and a line that drops off deletes its own.
     */
    recent: v.optional(v.array(v.object({ text: v.string(), from: v.string(), at: v.number(), files: v.optional(v.array(vStoredFile)) }))),
    /** Their picture in People (avatars.ts): kept in Perry's own storage, never linked to. */
    avatar: v.optional(v.object({
      /** Their own photo on WhatsApp or Telegram, as last fetched; none while they have none or hide it. */
      photo: v.optional(v.id("_storage")),
      /** When to ask the app for their photo again. */
      nextCheck: v.optional(v.number()),
      /** A picture the owner uploaded. */
      upload: v.optional(v.id("_storage")),
      /** Which generated picture, once the owner picked another. */
      seed: v.optional(v.number()),
      /** What shows. Unset: their photo when there is one, else the generated picture. */
      show: v.optional(v.union(v.literal("upload"), v.literal("generated"))),
    })),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_channel_external", ["channel", "externalId"])
    .index("by_status", ["status", "updatedAt"])
    .index("by_person", ["personName"])
    .index("by_parent", ["mergedInto"])
    .index("by_people", ["channel", "mergedInto", "updatedAt"])
    .searchIndex("search_people", { searchField: "personSearch" }),

  /** Suppression keys only. No profile is retained after Forget. */
  forgottenPeople: defineTable({ digest: v.string() }).index("by_digest", ["digest"]),

  /**
   * A project: a folder of the owner's chats about one thing (a channel's
   * scripts, a client, a trip), with instructions of its own for every chat in
   * it. Its chats know of each other and can read each other; chats outside it
   * cannot, and what Perry remembers in it stays in it (memories.projectId).
   * See projects.ts.
   */
  chatSends: defineTable({
    conversationId: v.id("conversations"), requestId: v.string(), payload: v.string(), createdAt: v.number(),
  }).index("by_request", ["conversationId", "requestId"]),

  machineRequests: defineTable({
    conversationId: v.id("conversations"), runnerId: v.id("runners"), requestId: v.string(), input: v.string(),
    projectId: v.optional(v.id("projects")), cwd: v.optional(v.string()),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("done"), v.literal("error")),
    result: v.optional(v.string()), error: v.optional(v.string()), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_runner", ["runnerId", "status"]).index("by_chat", ["conversationId", "createdAt"]).index("by_request", ["conversationId", "requestId"]),
  terminalSessions: defineTable({
    conversationId: v.id("conversations"), runnerId: v.id("runners"), sessionId: v.string(), cwd: v.string(),
    output: v.string(), offset: v.number(), status: v.union(v.literal("running"), v.literal("exited")), updatedAt: v.number(),
  }).index("by_chat", ["conversationId"]).index("by_runner", ["runnerId", "sessionId"]),

  userQuestions: defineTable({
    conversationId: v.id("conversations"), turnId: v.id("codexTurns"), nativeId: v.string(),
    questions: v.array(v.object({ id: v.string(), header: v.string(), question: v.string(), options: v.array(v.object({ label: v.string(), description: v.string() })), multiple: v.optional(v.boolean()) })),
    answers: v.optional(v.record(v.string(), v.array(v.string()))),
    status: v.union(v.literal("pending"), v.literal("answered")), createdAt: v.number(),
    /** Who answered, when it was a person in an app: where, which device and its name then (lib/idempotency.ts). */
    answeredBy: v.optional(v.object({ by: v.string(), device: v.optional(v.id("petDevices")), name: v.optional(v.string()), at: v.number() })),
    phone: v.optional(v.object({
      channel: v.union(v.literal("telegram"), v.literal("whatsapp")), externalId: v.string(), code: v.string(),
      whatsapp: v.optional(v.array(v.object({ index: v.number(), messageIds: v.array(v.string()), sentIds: v.array(v.string()) }))),
      telegram: v.optional(v.array(v.object({ index: v.number(), state: v.union(v.literal("sending"), v.literal("sent"), v.literal("uncertain")), messageIds: v.array(v.string()) }))),
    })),
    }).index("by_turn", ["turnId", "nativeId"]).index("by_chat", ["conversationId", "status"]).index("by_status", ["status"]).index("by_phone_code", ["phone.code"]).index("by_phone", ["phone.channel", "phone.externalId"]),

  projects: defineTable({
    runnerId: v.optional(v.id("runners")),
    workspaceRequestId: v.optional(v.id("machineRequests")),
    workspace: v.optional(v.object({ runnerId: v.id("runners"), path: v.string(), mode: v.union(v.literal("folder"), v.literal("worktree")), repository: v.optional(v.string()), branch: v.optional(v.string()) })),
    name: v.string(),
    /** The owner's standing instructions for its chats: tone, format, audience, rules. */
    instructions: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),

  /**
   * A note: a page of Markdown the owner and Perry both read and write (a
   * packing list, a trip plan, meeting notes, a weekly review). Every save
   * names the revision it was made from, and one made from an older revision
   * is refused, so a stale edit never overwrites a newer one. In a project,
   * only its chats reach it; outside one, every chat of the owner's does. A
   * chat with someone else never does. See notes.ts.
   */
  notes: defineTable({
    title: v.string(),
    /** A live document's editing chat; these documents have their own workspace. */
    liveChatId: v.optional(v.id("conversations")),
    /** Recent speech batches accepted by the editing chat, bounded to 32 retry receipts. */
    liveBatches: v.optional(v.array(v.string())),
    /** A Riff document's style: a skill's name (riff.ts), core or from the skills folder. Unset is Notes. */
    riffStyle: v.optional(v.string()),
    /** What the owner last asked of a Riff document's editing chat, to label the edit it proposes. */
    riffAsk: v.optional(v.string()),
    /**
     * A Riff document's edit from Perry that changes words already there: held for the owner to accept or reject
     * rather than written (notes.updateForAgent). What it was made against, so accepting can tell if that moved.
     */
    riffProposal: v.optional(v.object({
      content: v.string(),
      title: v.optional(v.string()),
      baseContent: v.string(),
      baseRevision: v.number(),
      instruction: v.optional(v.string()),
      at: v.number(),
    })),
    /** Markdown. */
    content: v.string(),
    /** Bumped by every save; a save from an older one is refused. */
    revision: v.number(),
    projectId: v.optional(v.id("projects")),
    /** Title and content together, for keyword search. */
    search: v.string(),
    /** Who saved it last. */
    by: v.union(v.literal("owner"), v.literal("assistant")),
    /** The chat it was saved from, when it was. */
    from: v.optional(v.id("conversations")),
    /** The revision its lines (memories.pageId) were last brought up to; behind, pages.indexAll does it. */
    linesAt: v.optional(v.number()),
    /**
     * A page of memory (pages.ts): About me, Things to remember, a day of the journal, a project's Journey, a
     * person, or what one chat kept to itself. Its lines are memories. None for the owner's other pages.
     */
    kind: v.optional(vPageKind),
    /** A journal page's day, YYYY-MM-DD on the owner's calendar. */
    day: v.optional(v.string()),
    /** A person's page: their name, lowercased, as the key it is found by. */
    person: v.optional(v.string()),
    /** A person's page: what the owner calls them besides their name ("my sister", "amma"), read from its lines. */
    aliases: v.optional(v.array(v.string())),
    /** A person's page: the contact (WhatsApp, Telegram) of that name, when only one has it. */
    contactId: v.optional(v.id("contacts")),
    /** The one chat a "chat" page belongs to: only that chat reads it. */
    conversationId: v.optional(v.id("conversations")),
    /**
     * Pinned: loaded into every chat that may read it, within the size budget (pages.standing). Unset, About me
     * and Things to remember are pinned and every other page is not; false unpins them.
     */
    pinned: v.optional(v.boolean()),
    /** Sections (headings) of an unpinned page that are pinned on their own. */
    pinnedSections: v.optional(v.array(v.string())),
    /**
     * Short summaries of its big sections (none: the part above any heading), written by the nightly consolidation
     * (brain_summarize): what a pinned page's section is sent as when it is too big to send whole (pages.standing).
     * How many lines the section had then, and when.
     */
    summaries: v.optional(v.array(v.object({ section: v.optional(v.string()), text: v.string(), lines: v.number(), at: v.number() }))),
    /** The Lately page: the last two weeks in short, kept by the nightly consolidation and sent after About me. */
    lately: v.optional(v.boolean()),
    /** A week of the journal rolled up into a summary the owner approved (compaction.ts); its day is the week's first. */
    rollup: v.optional(v.boolean()),
    /** Merged into another page with the owner's yes (compaction.ts, mergePages): it keeps a link there, and a person's page passes on to it. */
    mergedInto: v.optional(v.id("notes")),
    /** When it, or a section of it, was pinned: what is pinned later loads after. */
    pinnedAt: v.optional(v.number()),
    /** Made by moving memories from before pages into pages (pages.migrate); moving them back deletes it if nothing else is in it. */
    migrated: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_updated", ["updatedAt"])
    .index("by_live_chat", ["liveChatId"])
    .index("by_project", ["projectId", "updatedAt"])
    .index("by_title", ["title"])
    .index("by_kind", ["kind", "day"])
    .index("by_pinned", ["pinnedAt"])
    // A person's page by their key, for one step out on the map (brainMap.neighbourhoodOf).
    .index("by_person", ["person"])
    .searchIndex("search_text", { searchField: "search" }),

  /**
   * A Riff document's versions (riff.ts): what it said after each change, newest last, 60 kept per document.
   * Runs of dictation, and of the owner's typing, merge into one version; each accepted edit and restore is its own.
   */
  riffVersions: defineTable({
    noteId: v.id("notes"),
    title: v.string(),
    content: v.string(),
    kind: v.union(v.literal("dictation"), v.literal("typing"), v.literal("edit"), v.literal("restore")),
    /** The instruction an accepted edit came from. */
    label: v.optional(v.string()),
    at: v.number(),
  }).index("by_note", ["noteId", "at"]),

  /**
   * A call the desktop pet listened to (meetings.ts): its page of notes, which is an ordinary note, and how far it
   * has got. Asked for from the dashboard, then listening on one pet, then being written up by a runner, then done.
   */
  meetings: defineTable({
    speech: v.optional(v.object({ provider: v.union(v.literal("local"), v.literal("groq")), model: v.union(v.literal("small"), v.literal("large-v3-turbo")), language: v.string(), vocabulary: v.string() })),
    title: v.string(),
    status: v.union(v.literal("asked"), v.literal("listening"), v.literal("writing"), v.literal("done"), v.literal("failed")),
    /** The pet listening: one on another computer, or none for the one on Perry's own. */
    device: v.optional(v.id("petDevices")),
    /** The owner's page: what they type during the call, then the write-up too. May be deleted from Brain. */
    noteId: v.optional(v.id("notes")),
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
    /** When its pet last said it is still listening; long past, it was cut off (sweep). */
    aliveAt: v.number(),
    /** The owner pressed Stop in the dashboard; the pet closes up when it sees this. */
    stopAsked: v.optional(v.boolean()),
    /**
     * Which sides it could hear. When the computer's sound was not heard, `systemWhy` says why in a word the screens
     * turn into advice (convex/lib/meetings.ts heardLines): permission, windows-permission, old-os, missing-tool, unsupported, ended,
     * failed, or phone (recorded on a phone, which only has its microphone). Rows without it are older.
     */
    heard: v.optional(v.object({ mic: v.boolean(), system: v.boolean(), systemWhy: v.optional(v.string()) })),
    /**
     * Recorded on the owner's phone (convex/meetings.ts startPhone): no pet hears it, so none may touch it. The phone
     * sends its recording in pieces, each written down here (convex/speech.ts phonePiece): `pending` pieces are still
     * being written, and once the phone has stopped (`finishing`) the meeting closes when they are.
     */
    phone: v.optional(v.object({ pending: v.number(), finishing: v.optional(v.boolean()) })),
    segments: v.number(),
    /** Sound that went unwritten because the computer could not keep up. */
    droppedMs: v.optional(v.number()),
    eventId: v.optional(v.string()),
    joinUrl: v.optional(v.string()),
    attendees: v.optional(v.array(v.string())),
    attendeeEmails: v.optional(v.array(v.string())),
    peopleIds: v.optional(v.array(v.id("contacts"))),
    /** Who spoke, by the ids on its segments ("s1"), and what each is called; see convex/lib/meetings.ts SpeakerInfo. Rows without it are older, or had one voice. */
    speakers: v.optional(v.record(v.string(), vSpeaker)),
    template: v.optional(v.string()),
    /** Whether the owner or a calendar gave the title; otherwise the write-up may suggest one. */
    named: v.optional(v.boolean()),
    /** What the owner typed before the first write-up, kept for regenerating from. */
    typed: v.optional(v.string()),
    /**
     * When each line of the owner's notes was written, in milliseconds from the start of the call (meetings.setTyped),
     * kept beside the page rather than in it, so the write-up can set each line next to what was said then.
     */
    typedMarks: v.optional(v.array(v.object({ text: v.string(), at: v.number() }))),
    claim: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    attempts: v.optional(v.number()),
    /** The page's revision after the last write-up: the owner has edited it since if it moved on. */
    writtenRevision: v.optional(v.number()),
    writtenAt: v.optional(v.number()),
    /** `quote`: a short line from the transcript that shows where it came from; `at`: when in the call, in ms. */
    actions: v.optional(v.array(v.object({ text: v.string(), owner: v.optional(v.string()), quote: v.optional(v.string()), at: v.optional(v.number()), todoId: v.optional(v.id("todos")) }))),
    /** The last follow-up email drafted from the notes, and one being written now (meetings.ts). */
    followUp: v.optional(v.object({
      state: v.union(v.literal("writing"), v.literal("done"), v.literal("failed")),
      /** When it was asked for. */
      at: v.number(),
      claim: v.optional(v.string()),
      claimedAt: v.optional(v.number()),
      subject: v.optional(v.string()),
      body: v.optional(v.string()),
      writtenAt: v.optional(v.number()),
      error: v.optional(v.string()),
    })),
    error: v.optional(v.string()),
  })
    .index("by_started", ["startedAt"])
    .index("by_status", ["status", "startedAt"]),

  /** What was said in a meeting, a row for each chunk Whisper wrote; `seq` makes sending it again harmless. */
  meetingSegments: defineTable({
    meetingId: v.id("meetings"),
    seq: v.number(),
    source: v.union(v.literal("you"), v.literal("them")),
    /** Which of the meeting's speakers (its `speakers` map) said it, when voices were told apart. */
    speaker: v.optional(v.string()),
    startMs: v.number(),
    endMs: v.number(),
    text: v.string(),
  })
    .index("by_meeting", ["meetingId", "seq"])
    // Searching what was said across every meeting (meetings.search).
    .searchIndex("search_text", { searchField: "text" }),

  /** The owner's next few meetings, from a connected calendar, for the pet's heads-up. Replaced by each read. */
  upcomingMeetings: defineTable({
    eventId: v.string(),
    title: v.string(),
    startsAt: v.number(),
    endsAt: v.number(),
    joinUrl: v.optional(v.string()),
    attendees: v.optional(v.array(v.string())),
    attendeeEmails: v.optional(v.array(v.string())),
    /** What the event says it is about (its description), cut short: the agenda in the brief before it (lib/brief.ts). */
    description: v.optional(v.string()),
    /** The owner said not now, or already started it: no more heads-ups for this one. */
    dismissedAt: v.optional(v.number()),
  }).index("by_event", ["eventId"]),

  conversations: defineTable({
    liveSpeech: v.optional(v.array(v.object({ id: v.string(), startedAt: v.number() }))),
    followUp: v.optional(v.object({ runId: v.id("runs"), text: v.string(), since: v.number() })),
    createRequestId: v.optional(v.string()),
    /** Idempotency key of the last atomic edit/resend. */
    lastRewindRequest: v.optional(v.string()),
    channel: vChannel,
    externalId: v.string(), // telegram chat id, or a unique web session id
    threadId: v.string(),
    /**
     * The engine this chat's turns run on. A web chat takes the owner's
     * default engine when it is made, or at its first turn when none was
     * chosen yet, and keeps it; a phone, schedule or task chat left unset
     * follows the default as it changes. Picking another engine's model
     * changes it.
     */
    engine: v.optional(vEngine),
    /**
     * Perry moved the chat off `from` because it had no room (lib/routing.ts): to `to`, where a chat that follows
     * the default runs until the default has room again, or for a chat on an engine of its own, to `engine`.
     * Said above the composer until the owner picks a model, or the chat is back on its default.
     */
    moved: v.optional(v.object({ from: vEngine, to: v.optional(vEngine), why: v.string(), at: v.number() })),
    /**
     * Where the chat's engine session resumes: an opaque cursor its engine
     * made (for Codex, the thread id), versioned by that engine. Unset, the
     * next turn starts a session seeded with the chat's history.
     */
    resume: v.optional(v.object({ engine: vEngine, cursor: v.string(), version: v.number() })),
    /** Codex's thread, from before `resume`; still written for Codex chats, and read when `resume` is unset. */
    codexThreadId: v.optional(v.string()),
    /** The runner (computer) this chat's turns run on; its engine sessions are on that disk. */
    codexRunnerId: v.optional(v.id("runners")),
    /** The chat's model. Task chats inherit while unset; "" deliberately selects the engine default. */
    model: v.optional(v.string()),
    /** Thinking pick (/think). Task chats inherit while unset; "" deliberately selects the model default. */
    effort: v.optional(v.string()),
    /** Set when the chat is created, from installation.defaultAccess. Unset means supervised. */
    access: v.optional(vAccess),
    title: v.optional(v.string()),
    /** Set on the chat where a scheduled job's results collect. */
    jobId: v.optional(v.id("jobs")),
    /** Set on the chat a background task works in (tasks.ts). */
    taskId: v.optional(v.id("tasks")),
    parentConversationId: v.optional(v.id("conversations")),
    providerAgent: v.optional(v.object({
      id: v.string(), runId: v.id("runs"), status: v.union(v.literal("running"), v.literal("done"), v.literal("failed"), v.literal("cancelled")),
      startedAt: v.number(), updatedAt: v.optional(v.number()), finishedAt: v.optional(v.number()), prompt: v.optional(v.string()), text: v.optional(v.string()),
    })),
    branchedFromMessageId: v.optional(v.string()),
    pendingTurns: v.optional(v.number()),
    /** What this chat's engine session has been told of About me and each pinned section, by digest, so only what changed is sent again (lib/told.ts). */
    recallDigest: v.optional(v.string()),
    /** The project it is in (projects.ts). Only the owner's own web chats, and the chats of jobs and tasks set up in them. */
    projectId: v.optional(v.id("projects")),
    /** Digest of what its engine session was last told about its project, so it is told again only when that changes (projects.ts). */
    projectDigest: v.optional(v.string()),
    /** What the assistant sent here on its own (a job, an alert) since the owner last wrote; the next turn is told. */
    unprompted: v.optional(v.array(v.object({ at: v.number(), text: v.string() }))),
    lastMessageAt: v.number(),
    /** Pinned to the top of the dashboard's chat list, since then. */
    pinnedAt: v.optional(v.number()),
    /** When the owner last had this chat open; a reply after it is unseen. */
    seenAt: v.optional(v.number()),
    /** How full its Codex thread's context was after its last turn, 0 to 1, as the runner reported. */
    contextFill: v.optional(v.number()),
    /** The context window, in tokens, the chat's engine reported with its last turn: what is pinned gets a share of it (lib/budget.ts). */
    contextWindow: v.optional(v.number()),
    /** When memory was last checkpointed because the context filled up; cleared when Codex compacts it. */
    checkpointedAt: v.optional(v.number()),
    /**
     * From before projects: a chat that kept its memory to itself. Each one is
     * moved into a project of its own when Perry starts (projects.migrate), and
     * it is never set now; until then, other chats cannot read it.
     */
    project: v.optional(v.boolean()),
    /**
     * A chat with someone other than the owner (a person or a group, contacts.ts): sealed off from
     * everything of the owner's, with its own memory and no computer, keys or accounts.
     */
    contactId: v.optional(v.id("contacts")),
    /**
     * Web messages sent and not yet in the chat's history: from sendChat until
     * the turn is queued (codex.enqueueTurn), or kept in the history when it
     * cannot be (brain.handleTurn). The history only gets them when the reply
     * is saved, so without this a message vanishes on reload until then.
     */
    outbox: v.optional(v.array(v.object({ text: v.string(), at: v.number() }))),
    /**
     * Settled (settle.ts, after T3 Code's settled threads): done with, so the lists fold it under Settled. It counts
     * only while nothing newer happened in the chat: a message after it (lastMessageAt past settledAt) unsettles it
     * without anything having to clear this. `settledBy` says who: the owner (and on which device), an agent from a
     * chat, or Perry itself after the chat sat idle.
     */
    settledAt: v.optional(v.number()),
    settledBy: v.optional(v.object({
      by: v.union(v.literal("owner"), v.literal("agent"), v.literal("auto")),
      device: v.optional(v.id("petDevices")),
      name: v.optional(v.string()),
      chatId: v.optional(v.id("conversations")),
    })),
    /** When the owner last unsettled it by hand. */
    unsettledAt: v.optional(v.number()),
    /** Kept out of settling by itself after days idle, since then (T3's autoSettleDisabledAt). */
    autoSettleOff: v.optional(v.number()),
    /** An agent settled its own chat mid-reply: it settles when that reply ends well and nothing else waits (codex.markFinalized). */
    settleAtTurnEnd: v.optional(v.object({ at: v.number(), chatId: v.optional(v.id("conversations")), name: v.optional(v.string()) })),
  })
    .index("by_create_request", ["createRequestId"])
    .index("by_channel_external", ["channel", "externalId"])
    .index("by_channel_last", ["channel", "lastMessageAt"])
    .index("by_project", ["projectId", "lastMessageAt"])
    .index("by_parent", ["parentConversationId", "lastMessageAt"])
    // The pinned few, at the top of the chat list, without reading every chat (dashboard.ts, listedPage).
    .index("by_pinned", ["pinnedAt"])
    // Settled chats oldest first, for deleting those settled longer than the owner keeps them (settle.ts).
    .index("by_settled", ["settledAt"])
    // Chats still counting replies, for recovery's 30-second sweep, without reading every chat (recovery.ts).
    .index("by_pending_turns", ["pendingTurns"]),

  /**
   * Files attached to a chat turn. The bytes live either in the server's file
   * storage (Telegram's files) or on the owner's machine at `localPath`, wherever the agent (or the upload
   * inbox) put them, and the Next.js server on that machine serves them from
   * there. See app/api/media.
   */
  chatAttachments: defineTable({
    screenshot: v.optional(vScreenshot),
    /** Logical file shared by these immutable message copies. */
    libraryId: v.optional(v.id("library")),
    /** Inert path identity retained across removal, so a late upload cannot restore it. */
    originPath: v.optional(v.string()),
    /** Authenticated producer, kept even when a step/message is copied to another chat. */
    originRunnerId: v.optional(v.id("runners")),
    delivery: v.optional(vFileDelivery),
    /** Upload staged for editing this immutable message revision. */
    editOf: v.optional(v.id("agentMessages")),
    position: v.optional(v.number()),
    conversationId: v.id("conversations"),
    messageKey: v.string(),
    storageId: v.optional(v.id("_storage")),
    /** Absolute path on the owner's machine. */
    localPath: v.optional(v.string()),
    fileName: v.string(),
    contentType: v.string(),
    size: v.number(),
    createdAt: v.number(),
    /**
     * Deleted from the Library (library.ts): the file is gone, so the row keeps only its name, and the chat
     * says it was removed where it was. Neither storageId nor localPath is set on such a row.
     */
    removedAt: v.optional(v.number()),
  })
    .index("by_conversation", ["conversationId"])
    .index("by_message", ["conversationId", "messageKey"])
    .index("by_library", ["libraryId"])
    .index("by_path", ["localPath"])
    .index("by_storage", ["storageId"]),

  /**
   * The Library (issue #216): one row per file the owner gave Perry or Perry made, wherever it already is.
   * Nothing is copied: a row points at the file on this computer (localPath) or in Perry's storage
   * (storageId), and says who made it and where it came from. Kept in step with chatAttachments as files
   * are attached (library.index), filled from what was there before (library.backfill), and from Perry's
   * files folder (library.sync). Never a file of a chat with someone else. See library.ts.
   */
  library: defineTable({
    name: v.string(),
    contentType: v.string(),
    kind: vLibraryKind,
    size: v.number(),
    localPath: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    /** Origin identity only; never a path to read, preview or delete on this server. */
    originPath: v.optional(v.string()),
    originRunnerId: v.optional(v.id("runners")),
    by: v.union(v.literal("owner"), v.literal("perry")),
    from: vLibraryFrom,
    /** How it came to be (lib/library.ts, HOW). */
    how: vLibraryHow,
    /** The chat it came in or was made in, and the message's attachment key there; unset once that chat is deleted. */
    conversationId: v.optional(v.id("conversations")),
    messageKey: v.optional(v.string()),
    projectId: v.optional(v.id("projects")),
    jobId: v.optional(v.id("jobs")),
    taskId: v.optional(v.id("tasks")),
    /** Its name, lowercased, for search. */
    search: v.string(),
    createdAt: v.number(),
    versionOf: v.optional(v.id("library")),
    versionRoot: v.optional(v.id("library")),
    versionLabel: v.optional(v.string()),
    role: v.optional(v.union(v.literal("input"), v.literal("output"), v.literal("working"))),
  })
    .index("by_created", ["createdAt"])
    // Newest first with all the Library filters by, so what a filter or a search leaves out is told from the index alone.
    .index("by_listing", ["createdAt", "kind", "by", "from", "projectId", "search"])
    .index("by_path", ["localPath"])
    .index("by_storage", ["storageId"])
    .index("by_origin", ["originRunnerId", "originPath"])
    .index("by_version", ["versionOf"])
    .index("by_conversation", ["conversationId"]),

  /** Explicit membership, independent of the Library item's original attribution. */
  workspaceFiles: defineTable({
    conversationId: v.id("conversations"),
    sourceConversationId: v.id("conversations"),
    projectId: v.optional(v.id("projects")),
    libraryId: v.id("library"),
    kind: vLibraryKind,
    role: v.union(v.literal("input"), v.literal("output"), v.literal("working")),
    provenance: v.union(v.literal("uploaded"), v.literal("produced"), v.literal("attached")),
    messageKey: v.optional(v.string()),
    runId: v.optional(v.id("runs")),
    taskId: v.optional(v.id("tasks")),
    createdAt: v.number(),
  })
    .index("by_conversation", ["conversationId", "createdAt"])
    .index("by_project", ["projectId", "createdAt"])
    .index("by_conversation_role", ["conversationId", "role", "createdAt"])
    .index("by_project_role", ["projectId", "role", "createdAt"])
    .index("by_conversation_kind", ["conversationId", "kind", "createdAt"])
    .index("by_project_kind", ["projectId", "kind", "createdAt"])
    .index("by_item", ["conversationId", "libraryId"])
    .index("by_task", ["taskId"])
    .index("by_run", ["runId"])
    .index("by_library", ["libraryId"]),

  /** Hiding and pinning affect this view only, never the file or another scope. */
  workspaceViews: defineTable({
    scope: v.string(),
    libraryId: v.id("library"),
    hidden: v.boolean(),
    pinned: v.boolean(),
  }).index("by_item", ["scope", "libraryId"]),

  /**
   * Layered like OpenClaw's workspace memory. `profile` is USER.md: standing
   * preferences and relationships, written as directives. `core` is MEMORY.md:
   * durable facts and decisions. Both load into every turn. `daily` is
   * memory/YYYY-MM-DD.md: working notes, where today and yesterday load and
   * older days are reached through search. Rows written before the layers
   * existed have no kind and count as core.
   */
  memories: defineTable({
    answerSlot: v.optional(v.string()),
    text: v.string(),
    /** Server-owned Undo deadline; the durable scheduler settles it even with no browser open. */
    forgetAt: v.optional(v.number()),
    forgetError: v.optional(v.string()),
    tags: v.array(v.string()),
    source: v.string(),
    createdAt: v.number(),
    /** "page" for a line of one of the owner's pages, which is never loaded as a memory layer. */
    kind: v.optional(vLineKind),
    /** YYYY-MM-DD, for daily notes. */
    day: v.optional(v.string()),
    /** Replaced facts stay for the record and drop out of context and search. */
    supersededBy: v.optional(v.id("memories")),
    /** Unset on memories from before provenance was recorded. */
    origin: v.optional(vMemoryOrigin),
    /** When the owner last changed its text on the Memory page. */
    editedAt: v.optional(v.number()),
    /** When it was last said again or confirmed to still hold (remember with the same words), so it is not taken for stale. */
    confirmedAt: v.optional(v.number()),
    /**
     * A memory from before pages, moved into its page when (pages.migrate); with its words as they were, when they
     * had to become one line. Moving it back (pages.undoMigration) undoes exactly this.
     */
    migratedAt: v.optional(v.number()),
    migratedFrom: v.optional(v.string()),
    /**
     * A line moved from one of a project's journal days into its Journey (pages.mergeJournals, issue #227): when, the
     * day, and what that day's page was, so moving back (pages.undoMigration) makes it again as it was.
     */
    journalMove: v.optional(v.object({
      at: v.number(), day: v.string(), createdAt: v.number(), section: v.optional(v.string()), migrated: v.optional(v.boolean()), pinned: v.optional(v.boolean()),
    })),
    /** The journal lines a lasting memory was promoted from (the nightly consolidation): where it came from. */
    basedOn: v.optional(v.array(v.id("memories"))),
    /** The one chat it belongs to, out of every other chat. With neither this nor projectId: everywhere. */
    conversationId: v.optional(v.id("conversations")),
    /** The project it belongs to: seen in that project's chats, and in no other. */
    projectId: v.optional(v.id("projects")),
    /**
     * Who it is about, besides the owner: names, as the owner calls them ("Datta", "Arjun"). What
     * Settings → People shows for each person. Where it may be seen is still conversationId's to say.
     */
    about: v.optional(v.array(v.string())),
    /**
     * The to-do this note is the plan behind ("restock chicken on 29 Sep"). When the to-do moves, is ticked
     * off, put back or deleted, the note is superseded by one that says so (memories.followTodo).
     */
    todoId: v.optional(v.id("todos")),
    /**
     * Its meaning, for search by meaning (lib/embed.ts), and the model that made it. The server keeps the numbers
     * out of the row, in the vector index (server/db.ts): a row read back has no embedding, only embeddedWith.
     */
    embedding: v.optional(v.array(v.float64())),
    embeddedWith: v.optional(v.string()),
    /**
     * From before issue #220: the vector inside the row, base64 float32, and its model. Perry moves both into the
     * vector index when it starts (server/brainIndex.ts); an older Perry reading the row finds neither and makes
     * them again.
     */
    vector: v.optional(v.string()),
    vectorModel: v.optional(v.string()),
    /** What it is (lib/recall.ts weighs each its own way): a fact, a preference (strengthens when confirmed), or an episode (fades). */
    type: v.optional(v.union(v.literal("fact"), v.literal("preference"), v.literal("episode"))),
    /** When what it says happens, if not when it was said ("dentist on 28 Aug", said on the 14th), as a time. */
    eventAt: v.optional(v.number()),
    /** Until when it holds ("exam tomorrow"); past it, the line goes to the archive. */
    expiresAt: v.optional(v.number()),
    /** The line this one updates (replaces), extends (adds to) or derives from (an inference the owner approved). */
    relation: v.optional(v.object({ to: v.id("memories"), how: v.union(v.literal("updates"), v.literal("extends"), v.literal("derives")) })),
    /** How many times it was said again or confirmed (remember with the same words). */
    confirmCount: v.optional(v.number()),
    /** When it was last used: recalled into a turn, cited, edited, or on a page the owner opened (archive.ts). */
    lastUsedAt: v.optional(v.number()),
    /** Archived, unused past the owner's age or past expiresAt: out of turns and normal search, in deep search (archive.ts). */
    archivedAt: v.optional(v.number()),
    /** What its vector is searched under: its model, and whether it is live or archived (archive.vectorKeyOf). */
    vectorKey: v.optional(v.string()),
    /**
     * Taken out of its page by a change the owner approved (compaction.ts): which, and where it stood, so undo can
     * put it back. It stays as history, superseded by the line that replaced it.
     */
    compactedBy: v.optional(v.id("brainProposals")),
    compactedFrom: v.optional(v.object({ pageId: v.id("notes"), section: v.optional(v.string()), order: v.number() })),
    /**
     * The page it is a line of (pages.ts): a paragraph, list item or other block of its Markdown, kept in step
     * with the page on every save, so one search finds it with the memories. Its place and the heading it is under.
     */
    pageId: v.optional(v.id("notes")),
    order: v.optional(v.number()),
    section: v.optional(v.string()),
    /** Who wrote the line last, and the chat they wrote it from. */
    by: v.optional(vLineBy),
    from: v.optional(v.id("conversations")),
  })
    .index("by_created", ["createdAt"])
    .index("by_page", ["pageId", "order"])
    .index("by_answer", ["answerSlot"])
    .index("by_kind", ["kind", "createdAt"])
    .index("by_day", ["day", "createdAt"])
    .index("by_todo", ["todoId"])
    .index("by_project", ["projectId", "createdAt"])
    // The current lines a model has yet to embed, or embedded with another model (memories.unembedded).
    .index("by_embedded", ["supersededBy", "embeddedWith", "createdAt"])
    .index("by_archived", ["archivedAt"])
    /** Memories that name someone (`about` set), without reading every other: Brain's map (brainMap.ts). */
    .index("by_about", ["about"])
    .index("by_vector_key", ["vectorKey", "embeddedWith"])
    .searchIndex("search_text", { searchField: "text", filterFields: ["archivedAt"] })
    .vectorIndex("by_embedding", { vectorField: "embedding", dimensions: 768, filterFields: ["vectorKey", "day"] }),

  /**
   * Reversible changes to Brain (compaction.ts). Old decisions remain in history.
   */
  brainProposals: defineTable({
    answerSlot: v.optional(v.string()),
    /** An existing owner line used as a default. Undo removes its slot and keeps its words. */
    existingAnswerId: v.optional(v.id("memories")),
    // Tidying lines (merge, condense, rollup, infer); rearranging pages (#230): move lines, split some off to a page of
    // their own, merge one page into another, or make a topic page that gathers what is said across pages.
    kind: v.union(v.literal("merge"), v.literal("condense"), v.literal("rollup"), v.literal("infer"),
      v.literal("move"), v.literal("split"), v.literal("mergePages"), v.literal("topic"),
      // Legacy requests for lines read from outside (issue #136).
      v.literal("outside")),
    pageId: v.id("notes"),
    section: v.optional(v.string()),
    summary: v.string(),
    before: v.array(v.object({ id: v.id("memories"), text: v.string() })),
    after: v.array(v.string()),
    /** What it writes came from outside, or from lines that did: its lines are marked so (issue #136). */
    outside: v.optional(v.boolean()),
    /** Its kind and lines, so the same is not proposed twice. */
    key: v.string(),
    status: v.union(v.literal("pending"), v.literal("applied"), v.literal("declined"), v.literal("expired"), v.literal("stale"), v.literal("undone")),
    by: v.union(v.literal("review"), v.literal("assistant"), v.literal("job")),
    edited: v.optional(v.boolean()),
    approvalId: v.optional(v.id("approvals")),
    added: v.optional(v.array(v.id("memories"))),
    rollupPageId: v.optional(v.id("notes")),
    /** Rearranging: the page the lines go to (move, mergePages), or the title of the page made for them (split, topic). */
    targetPageId: v.optional(v.id("notes")),
    targetSection: v.optional(v.string()),
    title: v.optional(v.string()),
    /** Applied: where each line moved stood before, so Undo puts it back; the page made (split, topic). */
    moved: v.optional(v.array(v.object({ id: v.id("memories"), pageId: v.id("notes"), section: v.optional(v.string()) }))),
    madePageId: v.optional(v.id("notes")),
    /** mergePages: the merged page's words as they were, given back by Undo. */
    mergedContent: v.optional(v.string()),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    appliedAt: v.optional(v.number()),
    undoneAt: v.optional(v.number()),
  })
    .index("by_status", ["status", "createdAt"])
    .index("by_key", ["key"]),

  /**
   * Who and what a line mentions: a person (their page's key, lib/pages.personKey) or a project, so a question
   * naming them, or calling them what the owner does ("my sister"), finds what is said of them (lib/recall.ts).
   * Kept in step with each line when it is written (pages.syncLines).
   */
  mentions: defineTable({
    lineId: v.id("memories"),
    person: v.optional(v.string()),
    projectId: v.optional(v.id("projects")),
  })
    .index("by_line", ["lineId"])
    .index("by_person", ["person"]),

  /**
   * One row per agent turn: what came in, which model handled it, which tools
   * fired, what it cost, and how it ended. Debugging a chat bot without this is
   * guesswork.
   */
  runs: defineTable({
    conversationId: v.id("conversations"),
    prompt: v.string(),
    status: v.union(
      v.literal("running"),
      v.literal("ok"),
      v.literal("error"),
      v.literal("rejected"),
    ),
    steps: v.optional(v.number()),
    toolCalls: v.optional(v.array(v.string())),
    model: v.optional(v.string()),
    /** The engine, model and thinking level it was given, who chose them and why (lib/routing.ts). */
    route: v.optional(vRoute),
    usage: v.optional(vUsage),
    error: v.optional(v.string()),
    errorCode: v.optional(vTurnErrorCode),
    /** What it did, in a sentence ("Ran 2 commands and changed 3 files"), written when it ends (codex.markFinalized). */
    summary: v.optional(v.string()),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_conversation", ["conversationId"])
    .index("by_started", ["startedAt"])
    .index("by_status_started", ["status", "startedAt"])
    .index("by_finished", ["finishedAt"]),

  /**
   * What Codex did inside a run, one row per item: a command, a file change,
   * a tool call, a web search, a stretch of reasoning. The runner reports them
   * as they start and finish, so a trace fills in while its run is going.
   * Shaped like OpenTelemetry's gen_ai tool spans: `callId` is
   * gen_ai.tool.call.id, and `input` and `output` hold the call's arguments
   * and result, cut to about 2 KB.
   */
  runSpans: defineTable({
    desktop: v.optional(v.object({ app: v.optional(v.string()), target: v.string() })),
    /** Completed provider commentary eligible for a bounded owner progress update. */
    progress: v.optional(v.boolean()),
    runId: v.id("runs"),
    kind: vSpanKind,
    name: v.string(),
    callId: v.string(),
    status: vSpanStatus,
    /** When this step ended; absent on running steps and legacy traces. */
    endedAt: v.optional(v.number()),
    startedAt: v.number(),
    durationMs: v.optional(v.number()),
    input: v.optional(v.string()),
    output: v.optional(v.string()),
    /**
     * A step a sub-agent of the turn took (Claude's Agent or Task tool, a Codex spawned agent): the agent's id, as its
     * child chat keeps it (conversations.providerAgent.id). Unset: the turn's own step, and every step from before.
     */
    agent: v.optional(v.string()),
  })
    .index("by_run", ["runId", "callId"])
    .index("by_run_status", ["runId", "status"])
    /** A run's steps in the order they started, so the newest are read first (dashboard.getRunSteps). */
    .index("by_run_started", ["runId", "startedAt"]),

  // The owner's decision outlives a notice, without keeping the chat text.
  routineOffers: defineTable({ digest: v.string() }).index("by_digest", ["digest"]),

  /** One fixed weekly workflow. Its unique executor owns both the sources and
   * the outbox. No general-purpose instructions, tool names or bearer grants. */
  autopilots: defineTable({
    ...vWeeklyPolicy.fields,
    owner: v.literal("owner"), executor: v.string(), zone: v.string(), folderKey: v.string(),
    version: v.number(), started: v.number(), nextAt: v.optional(v.number()), lastDue: v.optional(v.number()),
    current: v.optional(v.id("autopilotRuns")),
    status: v.union(v.literal("active"), v.literal("paused"), v.literal("revoked"), v.literal("ended")),
  }).index("by_executor_due", ["executor", "status", "nextAt"]).index("by_executor_end", ["executor", "status", "endsAt"]),

  autopilotRuns: defineTable({
    planId: v.id("autopilots"), executor: v.string(), version: v.number(), due: v.number(), month: v.string(), revision: v.number(),
    state: v.union(v.literal("preparing"), v.literal("reading"), v.literal("review"), v.literal("approved"), v.literal("dispatching"),
      v.literal("sent"), v.literal("uncertain"), v.literal("failed"), v.literal("declined"), v.literal("cancelled"), v.literal("skipped")),
    deadline: v.optional(v.number()), subject: v.string(), recipient: v.string(), mailAccount: v.string(), body: v.optional(v.string()),
    history: v.array(v.object({ at: v.number(), event: v.string() })),
    usage: v.object({ runs: v.number(), tokens: v.number(), minor: v.number(), heldTokens: v.number(), heldMinor: v.number(), currency: v.string() }),
    steps: v.array(v.object({ step: v.string(), tokens: v.number(), minor: v.number(),
      state: v.union(v.literal("held"), v.literal("finished"), v.literal("failed")) })),
  }).index("by_plan", ["planId", "due"]).index("by_month", ["planId", "month"])
    .index("by_executor_deadline", ["executor", "deadline"]).index("by_executor_state", ["executor", "state"]),

  /** Scheduled prompts, run as Codex turns. See jobs.ts. */
  jobs: defineTable({
    /** Learned schedules always run in read-only preparation mode. */
    routine: v.optional(v.boolean()),
    name: v.string(),
    /** A cron expression in the owner's timezone. Absent for a one-time job. */
    schedule: v.optional(v.string()),
    /** When a one-time job runs. It runs once and is then paused. */
    runAt: v.optional(v.number()),
    /** The scheduler switched it off when its time came. Still true after a missed run is dismissed. */
    disabledByTick: v.optional(v.boolean()),
    /** What starts it instead of a time: an event in a connected app, or a file landing in a folder (triggers.ts). */
    trigger: v.optional(vTrigger),
    /** Settled files awaiting a folder run, and the batch held until it finishes. */
    pendingFiles: v.optional(v.array(v.string())),
    activeFiles: v.optional(v.array(v.string())),
    folderScheduled: v.optional(v.boolean()),
    prompt: v.string(),
    enabled: v.boolean(),
    builtin: v.optional(v.union(v.literal("heartbeat"), v.literal("daily-summary"), v.literal("consolidate"), v.literal("brain-review"))),
    /** A second copy of a built-in job, retired: the one kept (jobs.oneOfEach). Its chat and history stay. */
    duplicateOf: v.optional(v.id("jobs")),
    /** Which built-in job a retired copy was: a heartbeat's chat holds text from outside, so it keeps the heartbeat's limits (jobs.isHeartbeat). */
    duplicateKind: v.optional(v.union(v.literal("heartbeat"), v.literal("daily-summary"), v.literal("consolidate"), v.literal("brain-review"))),
    /** The model its runs use, picked on the Work page. Unset means the account's default. */
    model: v.optional(v.string()),
    /** The engine `model` is one of, set with it. */
    engine: v.optional(vEngine),
    /** Kept on `engine` whatever its plan: when that has no room, a run waits for its reset instead of moving (lib/routing.ts). */
    stay: v.optional(v.boolean()),
    /** Perry's pick of tier, model or thinking level for it (create_job, update_job); the owner's `model` wins over it. */
    pick: v.optional(vPerryPick),
    /** What its last run ran on, and why: where it was moved from, when it was. */
    route: v.optional(vRoute),
    /** A run waiting for an engine's plan to reset (lib/routing.ts): until when, and why. */
    waiting: v.optional(vWaiting),
    /** A built-in job's last time came with no engine ready for it (jobs.noEngine): why, until a run goes through. */
    noEngine: v.optional(v.string()),
    /** Runs in a row that failed for a reason other than a plan's limit, and when the first did (jobs.finished); cleared by a run that goes through. */
    failing: v.optional(v.object({ count: v.number(), since: v.number() })),
    /** A limit stopped it and Perry is getting it going again: told once, cleared when a run goes through. */
    recovery: v.optional(v.object({ at: v.number(), tries: v.number() })),
    /** The chat it was set up in, where its results go (channels.ts). Unset: the owner's messaging channel. */
    origin: v.optional(v.id("conversations")),
    /** Ceiling the owner saw when approving a one-time instruction after an outside read. */
    approvalAccess: v.optional(vAccess),
    /**
     * Runs it missed while Perry was paused (pause.ts): when the first was due,
     * how many, whether one was stopped by the pause, and the last event that
     * would have started it. Kept until the owner runs it or lets it go.
     */
    missed: v.optional(v.object({ at: v.number(), runs: v.number(), stopped: v.optional(v.boolean()), event: v.optional(v.string()) })),
    /** A note each run's result is added to, under the date (a weekly review's log). See notes.ts. */
    noteId: v.optional(v.id("notes")),
    nextRunAt: v.number(),
    lastRunAt: v.optional(v.number()),
    lastResult: v.optional(v.string()),
    /** Native query cursor rotates pending-decision context across Heartbeats. */
    decisionCursor: v.optional(v.string()),
    /**
     * What the Heartbeat's collection has seen of each account (composio.recentActivity), so a check reads only what is
     * new. goalsAt, threadsAt: when the heartbeat last weighed the goals no initiative covers, and the threads the owner
     * left open: it makes a turn for either only now and then, not at every half hour. before: all of this as it stood
     * before the run in flight was given its items, which a failed run gives back (jobs.finished).
     */
    activity: v.optional(v.object({
      sources: v.array(vSource), goalsAt: v.optional(v.number()), threadsAt: v.optional(v.number()),
      before: v.optional(v.object({ sources: v.array(vSource), goalsAt: v.optional(v.number()), threadsAt: v.optional(v.number()) })),
    })),
    /** What its runs used the last week, a day at a time (lib/jobUsage.ts): unset until an engine reports tokens for a run. */
    tokenUse: v.optional(v.object({
      days: v.array(v.object({ day: v.string(), runs: v.number(), input: v.number(), cacheRead: v.number(), cacheWrite: v.optional(v.number()), output: v.number() })),
      last: v.optional(v.number()),
    })),
    lastError: v.optional(v.string()),
    /** When the owner dismissed its last error from Needs you. */
    seenAt: v.optional(v.number()),
    conversationId: v.optional(v.id("conversations")),
    createdAt: v.number(),
  }).index("by_origin_once", ["origin", "runAt", "name"]),

  /** Local explicit auth failures that the provider account status has not caught up with. */
  connectorHealth: defineTable({
    accountId: v.string(),
    toolkit: v.string(),
    observedAt: v.number(),
    authExpiredAt: v.optional(v.number()),
  }).index("by_account", ["accountId", "toolkit"]),

  /**
   * Which account a Composio connection is signed in to (an email, a handle),
   * asked of the service once through a read-only "who am I" action, since
   * Composio does not keep it. See composio.accounts.
   */
  connectorAccounts: defineTable({
    /** Composio's connected account id. */
    accountId: v.string(),
    toolkit: v.string(),
    /** Unset when the service would not say; asked again after a day. */
    identity: v.optional(v.string()),
    profile: v.optional(v.object({
      email: v.optional(v.string()),
      username: v.optional(v.string()),
      displayName: v.optional(v.string()),
      workspace: v.optional(v.string()),
    })),
    checkedAt: v.number(),
  }).index("by_account", ["accountId"]),

  /**
   * The WhatsApp link, one row: which way the owner chose (their own number,
   * talking in "Message yourself", or a separate number for Perry), and what
   * the server's connection is doing, for the dashboard to show. See
   * whatsapp.ts and server/whatsapp.ts.
   */
  whatsappLink: defineTable({
    /** Synced: the computer holding the WhatsApp session. Only it connects (failure-cases.md, 29). */
    device: v.optional(v.string()),
    mode: v.union(v.literal("self"), v.literal("separate")),
    /** The owner asked to be linked (or is); false once unlinked. */
    wanted: v.boolean(),
    /** Link with a code typed on the phone instead of a QR: the phone's number, digits only. */
    phone: v.optional(v.string()),
    status: v.union(v.literal("starting"), v.literal("qr"), v.literal("code"), v.literal("connected"), v.literal("disconnected"), v.literal("logged-out"), v.literal("expired"), v.literal("off")),
    /** A QR to scan, as a PNG data URL, or an 8-character code to type, while linking. */
    qr: v.optional(v.string()),
    code: v.optional(v.string()),
    /** The linked account's own JID once connected. */
    me: v.optional(v.string()),
    error: v.optional(v.string()),
    updatedAt: v.number(),
  }),

  /**
   * What Perry said on his own (notify.ts): a job's result, a watch firing, a
   * reminder, an offer to pause something ignored. Kept so the rules for
   * unprompted messages can be kept: one that must wait (quiet hours, the
   * day's limit) is here with no sentAt until it goes, grouped with the rest.
   */
  sent: defineTable({
    jobTurnId: v.optional(v.id("codexTurns")),
    attachmentIds: v.optional(v.array(v.id("chatAttachments"))),
    queuedAt: v.optional(v.number()),
    taskDecision: v.optional(v.object({ taskId: v.id("tasks"), version: v.string(), turnId: v.optional(v.id("codexTurns")) })),
    from: v.union(v.literal("job"), v.literal("watch"), v.literal("reminder"), v.literal("offer"), v.literal("other")),
    /** The job or watch it came from; an offer names what it offers to pause. */
    fromId: v.optional(v.string()),
    name: v.optional(v.string()),
    text: v.string(),
    /** Where it goes, as deliver was told: the chat it came from, or unset for the owner's messaging app. */
    origin: v.optional(v.id("conversations")),
    /** Where it went: a messaging app or a web chat. Only a messaging app is held back. */
    channel: v.union(v.literal("web"), v.literal("telegram"), v.literal("whatsapp")),
    buttons: v.optional(v.array(v.array(v.object({ text: v.string(), data: v.string() })))),
    recipient: v.optional(v.string()),
    batchId: v.optional(v.id("sent")),
    reservedAt: v.optional(v.number()),
    deliveryText: v.optional(v.string()),
    deliveryState: v.optional(v.union(v.literal("held"), v.literal("sending"), v.literal("delivered"), v.literal("failed"), v.literal("uncertain"))),
    cancelledAt: v.optional(v.number()),
    externalStartedAt: v.optional(v.number()),
    deliveryError: v.optional(v.string()),
    seenAt: v.optional(v.number()),
    createdAt: v.number(),
    sentAt: v.optional(v.number()),
    /** Why it waited. */
    heldFor: v.optional(v.union(v.literal("quiet"), v.literal("limit"), v.literal("call"), v.literal("break"))),
    /** The next natural break, shared by the card, push and messenger. */
    breakAt: v.optional(v.number()),
    shownAt: v.optional(v.number()),
    noticeId: v.optional(v.id("sent")),
    opened: v.optional(v.boolean()),
    acted: v.optional(v.boolean()),
    /** A notice of one of Perry's own classes (lib/notices.ts): it is not counted against the daily limit. */
    noticeClass: v.optional(vNoticeClass),
    recap: v.optional(vRecap),
    /** What the screens offer as a button on a notice (lib/notices.ts, vNoticeAction). */
    actions: v.optional(vNoticeActions),
    offer: v.optional(vRoutineOffer),
    /** After this a notice is no longer worth saying, to a phone it waited for or on a screen (a brief once the meeting began). */
    expiresAt: v.optional(v.number()),
    /** The owner put it away on a screen. */
    dismissedAt: v.optional(v.number()),
  })
    .index("by_sent", ["sentAt"])
    .index("by_reserved", ["reservedAt"])
    .index("by_delivery", ["deliveryState", "reservedAt"])
    .index("by_batch", ["batchId"])
    .index("by_job_turn", ["jobTurnId"])
    .index("by_decision_task", ["taskDecision.taskId", "createdAt"])
    .index("by_decision_turn", ["taskDecision.turnId"])
    .index("by_from", ["fromId", "createdAt"])
    .index("by_break", ["breakAt"])
    .index("by_notice", ["noticeClass", "createdAt"]),

  /**
   * What is waiting to go out on WhatsApp. The connection lives in the server
   * process (server/whatsapp.ts), which sends these in order as they appear,
   * so a reply written while it reconnects goes when it is back.
   */
  scheduledFailures: defineTable({
    seenAt: v.optional(v.number()),
    scheduleId: v.string(), functionName: v.string(), state: v.union(v.literal("failed"), v.literal("uncertain")), createdAt: v.number(),
  }).index("by_created", ["createdAt"]),

  whatsappInbox: defineTable({
    seenAt: v.optional(v.number()),
    key: v.string(), account: v.string(), remote: v.string(), messageId: v.string(),
    mode: v.union(v.literal("self"), v.literal("separate")), payload: v.optional(v.string()),
    state: v.union(v.literal("pending"), v.literal("done"), v.literal("failed")),
    createdAt: v.number(), nextAt: v.number(), attempts: v.number(),
    acceptedAt: v.optional(v.number()), error: v.optional(v.string()),
    }).index("by_key", ["key"]).index("by_state", ["state", "createdAt"]).index("by_account_state", ["account", "state", "createdAt"]),

  whatsappProtocol: defineTable({
    key: v.string(), value: v.string(), createdAt: v.number(),
  }).index("by_key", ["key"]).index("by_created", ["createdAt"]),

  whatsappOutbox: defineTable({
    /** Progress is separate from final-reply delivery accounting. */
    progressTurnId: v.optional(v.id("codexTurns")),
    question: v.optional(v.object({ id: v.id("userQuestions"), index: v.number(), hash: v.string() })),
    seenAt: v.optional(v.number()),
    approvalId: v.optional(v.id("approvals")),
    turnId: v.optional(v.id("codexTurns")),
    messageId: v.optional(v.string()),
    deliveredAt: v.optional(v.number()),
    readAt: v.optional(v.number()),
    notificationId: v.optional(v.id("sent")),
    to: v.string(),
    kind: v.union(v.literal("text"), v.literal("typing"), v.literal("file"), v.literal("reaction"), v.literal("album")),
    album: v.optional(v.object({ images: v.number(), videos: v.number() })),
    albumParentId: v.optional(v.id("whatsappOutbox")),
    text: v.optional(v.string()),
    reaction: v.optional(v.object({ id: v.string(), fromMe: v.boolean(), remoteJid: v.optional(v.string()), participant: v.optional(v.string()), emoji: v.string() })),
    /** A file to send: in Perry's storage, or on this machine. */
    file: v.optional(v.object({ delivery: v.optional(vFileDelivery), storageId: v.optional(v.string()), localPath: v.optional(v.string()), fileName: v.string(), contentType: v.string() })),
    state: v.union(v.literal("pending"), v.literal("sending"), v.literal("sent"), v.literal("failed"), v.literal("uncertain")),
    createdAt: v.number(),
    sentAt: v.optional(v.number()),
    attempts: v.number(),
    error: v.optional(v.string()),
  }).index("by_state", ["state", "createdAt"]).index("by_progress_turn", ["progressTurnId"]).index("by_notification", ["notificationId"]).index("by_turn", ["turnId"]).index("by_message", ["messageId"]).index("by_approval", ["approvalId"]).index("by_question", ["question.id", "question.index"]),

  /** What a runner asked the owner before acting on their machine. See approvals.ts. */
  approvals: defineTable({
    /** Review desktop details only in Perry, and discard them as soon as the question is answered. */
    desktop: v.optional(v.boolean()),
    /** Accessibility input always needs the owner's decision, even if the chat switches to Full. */
    phoneInput: v.optional(v.boolean()),
    runnerId: v.id("runners"),
    turnId: v.optional(v.id("codexTurns")),
    conversationId: v.optional(v.id("conversations")),
    /**
     * "browser": a step in Perry's own browser that buys, sends or posts (lib/browser.ts, tools.ts).
     * "contact": someone new wrote to Perry, or added it to a group; "message": Perry wants to write to
     * someone for the first time (contacts.ts). Allowing either lets Perry talk with them from then on.
     * "permission": a native computer permission grant, scoped to its current turn; Full access allows it.
     */
    kind: v.union(v.literal("command"), v.literal("file"), v.literal("write"), v.literal("browser"), v.literal("contact"), v.literal("message"), v.literal("brain"), v.literal("tool"), v.literal("permission")),
    /** For "contact" and "message": who. */
    contactId: v.optional(v.id("contacts")),
    /** For "brain": the change to Brain it asks about (compaction.ts). */
    proposalId: v.optional(v.id("brainProposals")),
    /** An exact step can outlive an ordinary successful reply. Only an explicit decision may resume it. */
    followUp: v.optional(v.union(
      v.object({ kind: v.literal("schedule"), executor: v.string(), name: v.string(), prompt: v.string(), at: v.number(), zone: v.string(), access: vAccess, job: v.optional(v.id("jobs")) }),
      v.object({ kind: v.literal("mark"), executor: v.string() }),
    )),
    /** One immutable connected-account operation; retries never dispatch a second time. */
    connectedAction: v.optional(v.object({
      requestId: v.string(), scope: v.string(), turnId: v.id("codexTurns"),
      message: v.optional(v.string()),
      requiresConfirmation: v.optional(v.boolean()),
      state: v.union(v.literal("ready"), v.literal("executing"), v.literal("done"), v.literal("unknown")),
      startedAt: v.optional(v.number()), result: v.optional(v.string()),
    })),
    title: v.string(),
    detail: v.optional(v.string()),
    cwd: v.optional(v.string()),
    /** Files a change touches, which file rules match on. */
    paths: v.optional(v.array(v.string())),
    learnable: v.optional(vLearnable),
    /** What "Always allow" would remember for this request. Unset means it cannot be remembered. */
    alwaysAllow: v.optional(v.object({
      command: v.optional(v.string()),
      prefix: v.optional(v.boolean()),
      pathPrefix: v.optional(v.string()),
    })),
    /** "reviewing" while the runner's Codex reviewer looks at it; the owner is not asked yet. */
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("declined"), v.literal("expired"), v.literal("auto"), v.literal("reviewing")),
    decidedBy: v.optional(v.union(
      v.literal("terminal"), v.literal("dashboard"), v.literal("timeout"), v.literal("telegram"), v.literal("whatsapp"),
      v.literal("rule"), v.literal("reviewer"), v.literal("trust"),
      // Answered from a paired phone or desktop app, or its dashboard tab (server/devices.ts names the device).
      v.literal("phone"), v.literal("desktop"),
    )),
    /** The rule that allowed it, or the rule an "Always allow" answer created. */
    ruleId: v.optional(v.id("approvalRules")),
    /** The automatic reviewer's verdict. "error" is a failure or timeout, which asks the owner. */
    review: v.optional(v.object({
      verdict: v.union(v.literal("clear"), v.literal("caution"), v.literal("error")),
      reason: v.string(),
      model: v.optional(v.string()),
      ms: v.optional(v.number()),
    })),
    /** The prompt sent to the owner on Telegram, edited to the outcome once settled. */
    telegramChatId: v.optional(v.string()),
    telegramMessageId: v.optional(v.number()),
    /** The WhatsApp chat it was asked in, answered by replying 1, 2 or 3. */
    whatsappChatId: v.optional(v.string()),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
    /** Which paired phone or desktop app answered, and its name then, for "Answered on Mani's iPhone" (lib/idempotency.ts). */
    decidedDevice: v.optional(v.id("petDevices")),
    decidedByName: v.optional(v.string()),
  }).index("by_status", ["status", "createdAt"]).index("by_connected_request", ["conversationId", "connectedAction.requestId"])
    .index("by_mark", ["turnId", "connectedAction.message"])
    .index("by_prepared", ["followUp.kind", "status", "createdAt"])
    .index("by_schedule_time", ["conversationId", "followUp.name", "followUp.at", "createdAt"])
    .index("by_follow_up", ["conversationId", "followUp.name", "createdAt"]),

  /** Bounded evidence for suggestions, separate from the owner's durable grants. */
  approvalCounts: defineTable({
    runnerId: v.id("runners"),
    learnable: vLearnable,
    approvals: v.number(),
    denials: v.number(),
    updatedAt: v.number(),
    state: v.union(v.literal("counting"), v.literal("offered"), v.literal("closed")),
  }).index("by_scope", ["runnerId", "learnable.action", "learnable.where"])
    .index("by_updated", ["updatedAt"]).index("by_state", ["state"]),

  /** Manual command/file rules and learned grants for an exact server-derived scope. */
  approvalRules: defineTable({
    paused: v.optional(v.object({ scope: v.optional(vLearnable) })),
    runnerId: v.id("runners"),
    kind: v.union(v.literal("command"), v.literal("file"), v.literal("learned")),
    learnable: v.optional(vLearnable),
    approvals: v.optional(v.number()),
    command: v.optional(v.string()),
    /** Matches commands that start with `command` and chain nothing after it. */
    prefix: v.optional(v.boolean()),
    cwd: v.optional(v.string()),
    pathPrefix: v.optional(v.string()),
    uses: v.number(),
    lastUsedAt: v.optional(v.number()),
    createdFrom: v.optional(v.id("approvals")),
    createdAt: v.number(),
  }).index("by_runner", ["runnerId"]).index("by_scope", ["runnerId", "learnable.action", "learnable.where"]),

  /** Subscription turns are queued for the owner's outbound local runner. */
  codexTurns: defineTable({
    desktopTeaching: v.optional(v.boolean()),
    /** The Perry Live speech hold this message was a preview under (screen.voice). */
    voicePreview: v.optional(v.string()),
    /** Each owner takeover invalidates earlier desktop requests and approvals, even after Resume. */
    desktopTakeover: v.optional(v.object({ generation: v.number(), paused: v.boolean(), needsRead: v.boolean() })),
    whatsappProgress: v.optional(v.object({ at: v.number(), callId: v.string(), hash: v.string(), count: v.number() })),
    deliverySeenAt: v.optional(v.number()),
    deliveryNoticeAt: v.optional(v.number()),
    outgoingQueuedAt: v.optional(v.number()),
    deliveryError: v.optional(v.string()),
    mcpGrantHash: v.optional(v.string()),
    /** This turn's native session, retained if the chat switches engines while it runs. */
    sessionCursor: v.optional(v.string()),
    /** Accepted owner send awaiting brain preparation. It already owns its queue position and can be stopped/removed. */
    preparing: v.optional(v.boolean()),
    /** Only this reply may receive the follow-up. Unset means a separate turn. */
    steerTarget: v.optional(v.id("codexTurns")),
    /** Where the owner moved it in the chat's queue (queue.reorder, sendNow); unset, it waits by createdAt (queue.queuePosition). */
    queueOrder: v.optional(v.number()),
    /** Unset only on turns from before Perry ran on this computer, answered without a runner. */
    runnerId: v.optional(v.id("runners")),
    conversationId: v.id("conversations"),
    runId: v.id("runs"),
    /** The engine it runs on, always set; unset only on a turn from before engines. The table keeps its name from before engines. */
    engine: v.optional(vEngine),
    /** A turn that compacts the chat's engine session (/compact) rather than answering a message. */
    kind: v.optional(v.literal("compact")),
    prompt: v.string(),
    history: v.optional(v.string()),
    instructions: v.string(),
    /**
     * Memory recalled for this turn, sent to Codex as data ahead of the prompt
     * rather than as instructions. Never saved to the chat.
     */
    recalled: v.optional(v.string()),
    /** What this turn tells its session of About me and the pinned sections, and the session it was prepared against; see conversations.recallDigest. */
    recallDigest: v.optional(v.string()),
    /** Digest of what this turn told the chat about its project; see conversations.projectDigest. */
    projectDigest: v.optional(v.string()),
    /** A memory flush before /reset: nothing is shown or saved, and finishing it starts the chat afresh. */
    flush: v.optional(v.boolean()),
    /** A memory checkpoint (brain.checkpoint): nothing is shown or saved, and the chat goes on. */
    checkpoint: v.optional(v.boolean()),
    /** Its prompt is not the owner's (a greeting after the welcome page): only the reply is saved to the chat. */
    hidden: v.optional(v.boolean()),
    /** A built-in job's run: a new session with no earlier chat to read, everything it needs is in its prompt (jobs.run). */
    stateless: v.optional(v.boolean()),
    /** In a chat with someone other than the owner: the runner gives the engine no shell, files or computer, only Perry's guest tools. */
    guest: v.optional(v.boolean()),
    /** There, the one message it may react to: the person's own, or a group's that tagged Perry. Unset, it reacts to none. */
    guestMessage: v.optional(vGuestMessage),
    /** Immutable tool boundary for autonomous preparation, including after an owner answers the task. */
    preparation: v.optional(v.boolean()),
    /** The engine's model id to run this turn with. Unset means the engine's default. */
    requestedModel: v.optional(v.string()),
    /** Reasoning effort for the turn. Unset leaves it to the engine, as before thinking levels. */
    requestedEffort: v.optional(v.string()),
    /** The chat's access when the turn was queued. Unset means supervised. */
    access: v.optional(vAccess),
    /** The engine's own id for the turn, recorded when it starts; a steer must name it. */
    codexTurnId: v.optional(v.string()),
    /**
     * When the turn first read something from outside (a web page, an app's
     * data, a web search), which may carry instructions of its own. From then
     * on it retains outside provenance and standing-instruction protection (mcp.ts).
     */
    outsideAt: v.optional(v.number()),
    /**
     * Background tasks the owner's own message in this turn answered (blocked or failed in this chat when the turn
     * started) or started (queued before any outside read). Bound by the server, never by a tool argument: after an
     * outside read, only these may still be steered or resumed (issue #351). Unset for a turn that is not the owner's message.
     */
    ownerTasks: v.optional(v.array(v.id("tasks"))),
    /** Parsed only from the original, clean owner message at claim time, before any tool results. */
    readPlan: v.optional(v.object({
      messages: v.array(v.string()), account: v.optional(v.string()), explicit: v.boolean(),
      rule: v.optional(v.id("approvalRules")), until: v.number(), executor: v.string(),
    })),
    /** The memories the reply said it relied on (its last line, taken off; memories.MEMORY_LINE). */
    memoryIds: v.optional(v.array(v.id("memories"))),
    /** Attachment key for media the turn produced, such as generated images. */
    mediaKey: v.optional(v.string()),
    /** The owner asked to stop this turn; the runner interrupts its engine. */
    stopRequested: v.optional(v.boolean()),
    /**
     * The agent asked for longer (take_longer, mcp.ts): until then the
     * runner's watchdog lets the turn run on, however quiet or long.
     */
    patienceUntil: v.optional(v.number()),
    patienceWhy: v.optional(v.string()),
    /** The turn ended because the owner stopped it. */
    stopped: v.optional(v.boolean()),
    /** Its engine hit a limit: routing is handing the turn to an untried eligible engine. */
    retrying: v.optional(v.boolean()),
    /** The turn this one tries again, on another engine. */
    retryOf: v.optional(v.id("codexTurns")),
    /** Durable wait for a provider-reported reset; no engine turn runs meanwhile. */
    waiting: v.optional(vWaiting),
    /** Bound automatic same-engine resumptions within one owner request. */
    resetResumes: v.optional(v.number()),
    /** Finalizing steps already done, so a retried finalize never repeats one. */
    reportedAt: v.optional(v.number()),
    savedAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    reactionAt: v.optional(v.number()),
    reactionEvent: v.optional(v.boolean()),
    /** An intentional NO_REPLY, including owner turns without a reaction. */
    reactionOnly: v.optional(v.boolean()),
    webReaction: v.optional(v.string()),
    /** When a finalize last started, so the recovery sweep does not run a second one beside it. */
    finalizingAt: v.optional(v.number()),
    /** Server-observed runner ownership of this running turn, independent of output. */
    lastHeartbeatAt: v.optional(v.number()),
    /** Recovery's reactive liveness warning; cleared only by genuine liveness. */
    unresponsiveAt: v.optional(v.number()),
    /** The reply so far, while Codex is still writing it. */
    partial: v.optional(v.string()),
    /**
     * When its streamed reply first had text (lib/turn-stream.ts), set once: what the chat and its activity read for
     * "writing" instead of turnStreams, which every chunk rewrites, so a chunk refetches only the stream itself.
     */
    streamingAt: v.optional(v.number()),
    /** Telegram: the message that shows the reply as it streams, edited as it grows. */
    telegramMessageId: v.optional(v.number()),
    telegramEditedAt: v.optional(v.number()),
    telegramEditing: v.optional(v.boolean()),
    attachments: v.optional(v.array(vTurnAttachment)),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("done"), v.literal("error")),
    response: v.optional(v.string()),
    error: v.optional(v.string()),
    errorCode: v.optional(vTurnErrorCode),
    model: v.optional(v.string()),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    finalizedAt: v.optional(v.number()),
    /**
     * When its inputs (instructions, history, recalled) were let go: once a turn is finalized nothing reads them, and
     * they were most of every turn's ~120 kB, read back by every sweep and list of turns (codex.ts, clearedInputs).
     */
    inputsClearedAt: v.optional(v.number()),
  })
    .index("by_delivery_error", ["deliveryError"])
    .index("by_runner_status", ["runnerId", "status"])
    .index("by_status", ["status"])
    .index("by_run", ["runId"])
    .index("by_conversation_status", ["conversationId", "status"])
    // A chat's finished turns not saved yet (getChatMessages): found in the index, without reading each turn's instructions.
    .index("by_conversation_status_saved", ["conversationId", "status", "savedAt"])
    .index("by_reset_wait", ["waiting.until"])
    // Unfinalized turns (both unset) are all recovery ever acts on; finalized ones still holding inputs are cleared
    // in batches (recovery.ts).
    .index("by_inputs_cleared_finalized", ["inputsClearedAt", "finalizedAt"])
    // A chat's turns not yet finalized, without reading its finished ones (tasks.ts, turnAhead).
    .index("by_conversation_finalized", ["conversationId", "finalizedAt"]),

  /** Bounded stream bookkeeping; reply text is stored as append-only deltas. */
  turnStreams: defineTable({
    turnId: v.id("codexTurns"),
    /** Source UTF-16 length, unaffected by display redaction. */
    length: v.number(),
    /** Last reset request ID, for retries after commit/redaction. */
    resetKey: v.optional(v.string()),
    telegramMessageId: v.optional(v.number()),
    telegramEditedAt: v.optional(v.number()),
    telegramEditing: v.optional(v.boolean()),
  }).index("by_turn", ["turnId"]),

  turnStreamChunks: defineTable({
    turnId: v.id("codexTurns"),
    offset: v.number(),
    text: v.string(),
  }).index("by_turn_offset", ["turnId", "offset"]),

  /** A call on the linked WhatsApp, from its first ring to its end (whatsapp.callEvent). */
  calls: defineTable({
    /** WhatsApp's id for the call. */
    waCallId: v.string(),
    /** The chat it came from, when Perry has one with the caller. */
    conversationId: v.optional(v.id("conversations")),
    /** Who called. */
    from: v.string(),
    status: v.union(v.literal("ringing"), v.literal("active"), v.literal("ended")),
    isVideo: v.optional(v.boolean()),
    isGroup: v.optional(v.boolean()),
    startedAt: v.number(),
    answeredAt: v.optional(v.number()),
    endedAt: v.optional(v.number()),
    /** From answer to end, or from the first ring when it was never answered. */
    durationMs: v.optional(v.number()),
    /** How it ended, as WhatsApp said: reject, timeout or terminate. */
    endedReason: v.optional(v.string()),
  })
    .index("by_conversation", ["conversationId", "startedAt"])
    .index("by_waCallId", ["waCallId"]),

  /**
   * A message the owner sent while a reply was running. It joins that turn
   * through Codex's turn/steer; one that cannot (the turn ended, or Codex
   * refused) becomes an ordinary queued turn, so it keeps what a turn needs.
   */
  codexSteers: defineTable({
    /** The running turn it joins. */
    turnId: v.id("codexTurns"),
    /** The engine of that turn. */
    engine: v.optional(vEngine),
    runnerId: v.id("runners"),
    conversationId: v.id("conversations"),
    runId: v.id("runs"),
    prompt: v.string(),
    hidden: v.optional(v.boolean()),
    outsideAt: v.optional(v.number()),
    history: v.optional(v.string()),
    instructions: v.string(),
    preparation: v.optional(v.boolean()),
    requestedModel: v.optional(v.string()),
    requestedEffort: v.optional(v.string()),
    access: v.optional(vAccess),
    attachments: v.optional(v.array(vTurnAttachment)),
    /** Waiting for the runner, joined the turn, or turned into a queued turn of its own. */
    status: v.union(v.literal("pending"), v.literal("applied"), v.literal("queued")),
    /** Why Codex would not take it, when it was queued instead. */
    error: v.optional(v.string()),
    queuedTurnId: v.optional(v.id("codexTurns")),
    createdAt: v.number(),
    appliedAt: v.optional(v.number()),
    /** The engine showed it read it only after the reply it was sent into (its result), so the chat shows it below that reply. */
    late: v.optional(v.boolean()),
  })
    .index("by_runner_status", ["runnerId", "status"])
    .index("by_turn_status", ["turnId", "status"])
    .index("by_conversation_status", ["conversationId", "status"])
    .index("by_run", ["runId"])
    .index("by_status", ["status"]),

  /**
   * A web chat waiting for a name. Its first message titles it at once; any
   * runner then asks a quick Codex model for a short name (runner/title.ts)
   * and replaces that, unless the owner renamed the chat first. See titles.ts.
   */
  chatTitles: defineTable({
    conversationId: v.id("conversations"),
    /** The first message, which the name is made from. */
    text: v.string(),
    /** The title the chat was given when the message was sent; a different one means the owner renamed it. */
    provisional: v.string(),
    requestedAt: v.number(),
    /** A runner is naming it; another may take it over once this is old. */
    claimedAt: v.optional(v.number()),
  })
    .index("by_conversation", ["conversationId"]),

  /**
   * A chat's message history (the conversation's `threadId`). Each channel's
   * chats share a userId ("web:dashboard", "telegram:<chat>"), which is what
   * search_chats searches within. See agentStore.ts.
   */
  /** Native message receipts let reactions refer to the exact phone message, including before a turn finishes. */
  channelMessages: defineTable({
    channel: v.union(v.literal("telegram"), v.literal("whatsapp")),
    externalId: v.string(),
    messageId: v.string(),
    text: v.string(),
    isPerry: v.optional(v.boolean()),
    fromMe: v.optional(v.boolean()),
    remoteJid: v.optional(v.string()),
    participant: v.optional(v.string()),
    perryReaction: v.optional(v.string()),
    ownerReaction: v.optional(v.array(v.string())),
    ownerReactionAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_message", ["channel", "externalId", "messageId"])
    .index("by_chat", ["channel", "externalId", "createdAt"])
    .index("by_created", ["createdAt"]),

  /** Owner phone messages waiting for a quiet window, with a durable, replaceable flush. */
  phoneInbox: defineTable({
    messageIds: v.optional(v.array(v.string())),
    outside: v.optional(v.boolean()),
    conversationId: v.id("conversations"), parts: v.array(v.string()), title: v.optional(v.string()),
    firstAt: v.number(), dueAt: v.number(), scheduledId: v.optional(v.id("_scheduled_functions")),
  }).index("by_conversation", ["conversationId"]),

  telegramReceipts: defineTable({
    botId: v.string(), updateId: v.number(), acceptedAt: v.number(),
  }).index("by_bot_update", ["botId", "updateId"]).index("by_accepted", ["acceptedAt"]),

  agentThreads: defineTable({
    userId: v.optional(v.string()),
    title: v.optional(v.string()),
  }),

  agentMessages: defineTable({
    ownerReaction: v.optional(v.string()),
    perryReaction: v.optional(v.string()),
    runId: v.optional(v.id("runs")),
    threadId: v.id("agentThreads"),
    userId: v.optional(v.string()),
    /** Position in the thread; later messages have higher numbers. */
    order: v.number(),
    message: v.object({ role: v.union(v.literal("user"), v.literal("assistant"), v.literal("system"), v.literal("tool")), content: v.string() }),
    text: v.string(),
    /** Who wrote an assistant message when it was not Codex on the owner's computer. */
    provider: v.optional(v.string()),
    model: v.optional(v.string()),
  })
    .index("by_thread_order", ["threadId", "order"])
    .searchIndex("search_text", { searchField: "text", filterFields: ["userId", "threadId"] }),

  /**
   * Two-way sync (server/sync, docs/multi-device-sync.md). One row per computer
   * in the sync group, written by that computer: what it is, its Perry folder
   * (paths in Perry's own folders are rewritten to each computer's), its schema,
   * and when it was last up. Synced.
   */
  syncDevices: defineTable({
    device: v.string(),
    name: v.string(),
    platform: v.optional(v.string()),
    home: v.string(),
    schema: v.string(),
    joinedAt: v.number(),
    seenAt: v.number(),
    removedAt: v.optional(v.number()),
  }).index("by_device", ["device"]),

  /** One row: which computer is main (crons, long schedules, Telegram), and whether another takes over while it is off. Synced. */
  syncSettings: defineTable({
    primary: v.string(),
    takeover: v.boolean(),
    updatedAt: v.number(),
  }),

  /**
   * This computer's view of each computer it syncs with: reachable or not, and
   * why not (another version, clocks apart, removed). Never synced: each
   * computer sees its own connections. Written by server/sync/engine.ts.
   */
  syncLinks: defineTable({
    device: v.string(),
    name: v.string(),
    url: v.optional(v.string()),
    /** This computer asks that one for changes; otherwise that one asks this one. */
    dials: v.boolean(),
    state: v.union(v.literal("connecting"), v.literal("ok"), v.literal("catching-up"), v.literal("offline"), v.literal("version"), v.literal("clock"), v.literal("removed"), v.literal("error")),
    detail: v.optional(v.string()),
    heardAt: v.optional(v.number()),
    syncedAt: v.optional(v.number()),
    skewMs: v.optional(v.number()),
  }).index("by_device", ["device"]),
});
