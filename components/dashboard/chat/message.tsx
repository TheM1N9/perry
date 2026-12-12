"use client";

import { BrainIcon, CheckIcon, CircleAlertIcon, Clock3Icon, CopyIcon, FilePlusIcon, GitBranchIcon, PencilIcon, RefreshCwIcon, RotateCcwIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { Fragment, memo, useMemo, type ReactNode } from "react";
import type { ChatAgent, ChatMessage as ServerMessage, MessageDelivery, QueuedTurn } from "@/convex/dashboard";
import { STARTING } from "@/convex/lib/activity";
import type { EngineKind } from "@/convex/lib/engines";
import { fullDate, timeOf } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopy } from "../common";
import { AgentRows } from "./agents";
import { AttachmentList, type Attachment } from "./attachments";
import { Markdown } from "./markdown";
import { QueueRemoveButton } from "./queue-remove-button";
import { LiveWork, WorkSummary, type Turn } from "./work";
import { WorkLogBlock, WorkLogRow } from "./work-log";
import { ProviderIcon } from "../provider-icon";
import { ReactionBadges, ReactionPicker } from "./reactions";
import { BEFORE_START, MessageDeliveryStatus, deliveryText } from "./message-delivery";

export type ChatMessage = { attachmentKey?: string; id: string; role: string; text: string; createdAt: number; attachments: Attachment[]; pending?: boolean; delivery?: ServerMessage["delivery"]; queued?: QueuedTurn; steer?: ServerMessage["steer"]; memories?: Array<{ id: string; text: string }>; reactions?: { owner?: string; perry?: string } };

function Action({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  "use memo";
  return (
    <Tooltip>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-foreground" aria-label={label} onClick={onClick} disabled={disabled} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function CopyAction({ text }: { text: string }) {
  "use memo";
  const { copied, copy } = useCopy();
  return <Action label={copied ? "Copied" : "Copy"} onClick={() => copy(text)}>{copied ? <CheckIcon /> : <CopyIcon />}</Action>;
}

/**
 * A saved reply stops being styled, laid out and painted once it has been scrolled out of view (content-visibility), so
 * a chat of hundreds of loaded messages costs a streamed tick or a resize only what is in view
 * (pingdotgg/t3code#42582). It is drawn in full first and given content-visibility only once out of view: Chrome lays
 * out an element that gets it at its placeholder height and leaves it unpainted for a frame, which on screen is a blank
 * flash and a jump. Out of view it keeps its last drawn height, and Chrome draws it again before it scrolls back in.
 * Only the reply's body, full width: the actions below it sit outside the row's box (-ml-2) and would be clipped, and a
 * bubble of yours is as wide as its words, which a skipped box has none of. The reply being written is never one.
 */
let awayObserver: IntersectionObserver | undefined;
function skipWhileAway(element: HTMLDivElement | null) {
  if (!element || typeof IntersectionObserver === "undefined") return;
  awayObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) continue;
      (entry.target as HTMLElement).style.contentVisibility = "auto";
      awayObserver!.unobserve(entry.target);
    }
  });
  awayObserver.observe(element);
  return () => awayObserver?.unobserve(element);
}
const REMEMBERED_HEIGHT = "[contain-intrinsic-height:auto_16rem]";

/**
 * One turn. Yours sit right in a quiet bubble; the assistant's run the full
 * width of the column, unboxed, since that is what you read. The actions show
 * on hover and focus, and always on the newest reply.
 */
export const MessageRow = memo(function MessageRow({ message, work, agents, assistant, latest, canRegenerate, canEdit, canBranch = true, busy, skills, replyingTo = false, onEdit, onRegenerate, onBranch, onSaveNote, onReact }: {
  message: ChatMessage;
  /** The run that wrote this reply, when it took steps: "Worked for 46s" above it. */
  work?: Turn;
  agents?: ChatAgent[];
  assistant: string;
  latest: boolean;
  canRegenerate: boolean;
  canEdit: boolean;
  /** Off in a Telegram or WhatsApp chat, which only the web app's own chats branch from. */
  canBranch?: boolean;
  /** The reply on its way is for this message, and says its stage in its working row (ReplyInProgress), not under it. */
  replyingTo?: boolean;
  busy: boolean;
  /** The skills there are, so a "$name" of one is marked in your messages. */
  skills?: ReadonlySet<string>;
  onEdit: (message: ChatMessage) => void;
  onRegenerate: (message: ChatMessage) => void;
  onBranch: (message: ChatMessage) => void;
  /** Keep this reply as a note of its own. */
  onSaveNote?: (message: ChatMessage) => void;
  onReact?: (message: ChatMessage, emoji: string) => Promise<void>;
}) {
  "use memo";
  const mine = message.role === "user";
  // Not in the history until its reply saves it, so there is nothing yet to edit or branch from.
  const saved = !message.pending;
  return (
    <Message id={message.attachmentKey ? `message-${message.attachmentKey}` : undefined} data-message-id={message.id} align={mine ? "end" : "start"} data-role={mine ? "user" : "assistant"}>
      <MessageContent className="gap-1">
        <h3 className="sr-only">{mine ? "You said" : `${assistant} said`}</h3>
        {mine ? (
          <Bubble align="end" variant="muted" className="max-w-[85%]">
            <BubbleContent className="rounded-3xl px-4 py-2.5 text-md [overflow-wrap:anywhere]">
              <div data-cite-text data-message-text><Markdown text={message.text} skills={skills} /></div>
              <AttachmentList attachments={message.attachments} align="end" />
            </BubbleContent>
          </Bubble>
        ) : (
          <div ref={skipWhileAway} className={cn("w-full min-w-0", REMEMBERED_HEIGHT)}>
            {work && <WorkSummary work={work} state={work.status === "ok" ? "done" : "failed"} omitText={message.text}><AgentRows agents={agents ?? []} /></WorkSummary>}
            <div data-cite-text data-message-text><Markdown text={message.text} /></div>
            <AttachmentList attachments={message.attachments} />
            {message.memories && message.memories.length > 0 && <FromMemory memories={message.memories} />}
          </div>
        )}
        {mine && !replyingTo && <MessageDeliveryStatus delivery={message.delivery} />}
        {/* Waiting in the queue it is under Up next (up-next.tsx); here only while it waits behind nothing (dashboard.QueuedTurn, now). */}
        {mine && message.queued && <QueueRemoveButton queued={message.queued} />}
        <MessageFooter className="flex-wrap gap-x-2 gap-y-1 px-0 font-normal">
          <div className={cn(
            "flex items-center gap-0.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100",
            !mine && "-ml-2", latest && !mine && "[@media(hover:hover)]:opacity-100",
          )}>
            {mine && (
              <time className="nums mr-1 text-xs text-muted-foreground" dateTime={new Date(message.createdAt).toISOString()} title={fullDate(message.createdAt)}>
                {timeOf(message.createdAt)}
              </time>
            )}
            <CopyAction text={message.text} />
            {saved && onReact && <ReactionPicker current={message.reactions?.owner} onChange={(emoji) => onReact(message, emoji)} />}
            {mine && canEdit && saved && <Action label="Edit and resend" disabled={busy} onClick={() => onEdit(message)}><PencilIcon /></Action>}
            {!mine && canRegenerate && saved && <Action label="Regenerate reply" disabled={busy} onClick={() => onRegenerate(message)}><RefreshCwIcon /></Action>}
            {saved && canBranch && <Action label="Branch into a new chat" disabled={busy} onClick={() => onBranch(message)}><GitBranchIcon /></Action>}
            {!mine && saved && onSaveNote && <Action label="Save as note" onClick={() => onSaveNote?.(message)}><FilePlusIcon /></Action>}
            {!mine && (
              <time className="nums ml-1 text-xs text-muted-foreground" dateTime={new Date(message.createdAt).toISOString()} title={fullDate(message.createdAt)}>
                {timeOf(message.createdAt)}
              </time>
            )}
          </div>
          <ReactionBadges {...message.reactions} assistant={assistant} onChange={saved && onReact ? (emoji) => onReact(message, emoji) : undefined} />
        </MessageFooter>
      </MessageContent>
    </Message>
  );
});

/**
 * What a reply remembered: the memories it said it relied on, each a link to
 * it in Brain, where a wrong one can be put right.
 */
function FromMemory({ memories }: { memories: Array<{ id: string; text: string }> }) {
  "use memo";
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-memories>
      <BrainIcon className="size-3.5" aria-hidden />
      <span>From memory:</span>
      {memories.map((memory, index) => (
        <Fragment key={memory.id}>
        {index > 0 && <span aria-hidden>·</span>}
        <Tooltip>
          <TooltipTrigger render={<Link href={`/brain?q=${encodeURIComponent(memory.text.slice(0, 60))}`} />}
            className="max-w-64 truncate rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">
            {memory.text}
          </TooltipTrigger>
          <TooltipContent className="max-w-80 text-pretty">{memory.text}</TooltipContent>
        </Tooltip>
        </Fragment>
      ))}
    </div>
  );
}

/**
 * Your message, shown the moment you send it while it uploads and Perry takes it in. One that could not be sent stays
 * here, in place, saying why, with Retry, Edit (back into the composer) and Discard (undone from its toast).
 */
export function PendingRow({ text, attachments, skills, delivery, replyingTo = false, failed, requestId, onRetry, onEdit, onDiscard }: {
  text: string; attachments: Attachment[]; skills?: ReadonlySet<string>; delivery?: ServerMessage["delivery"];
  /** The reply on its way is for this message, and says its stage in its working row (ReplyInProgress), not under it. */
  replyingTo?: boolean;
  /** Not sent: why, whether it goes again by itself, and whether Perry is out of reach right now. */
  failed?: { error: string; retryable: boolean; offline: boolean };
  requestId?: string;
  onRetry?: (requestId: string) => void;
  onEdit?: (requestId: string) => void;
  onDiscard?: (requestId: string) => void;
}) {
  "use memo";
  const waitingForNetwork = Boolean(failed?.retryable && failed.offline);
  return (
    <Message align="end" data-role="user" data-pending={failed ? "failed" : true}>
      <MessageContent className="gap-1">
        <Bubble align="end" variant="muted" className={cn("max-w-[85%]", failed && "opacity-70")}>
          <BubbleContent className="rounded-3xl px-4 py-2.5 text-md [overflow-wrap:anywhere]">
            <Markdown text={text} skills={skills} />
            <AttachmentList attachments={attachments} align="end" />
          </BubbleContent>
        </Bubble>
        {failed && requestId ? (
          // Waiting for the network is not an error: said quietly, and only a refusal is in red.
          <div role={waitingForNetwork ? "status" : "alert"} data-unsent className="flex max-w-[85%] flex-wrap items-center justify-end gap-x-1 gap-y-0.5 self-end text-xs">
            {waitingForNetwork ? <Clock3Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden /> : <CircleAlertIcon className="size-3 shrink-0 text-destructive" aria-hidden />}
            <span className={waitingForNetwork ? "text-muted-foreground" : "text-destructive"}>{waitingForNetwork ? "Not sent yet. It sends when Perry is reachable." : `Couldn't send: ${failed.error.replace(/\.$/, "")}.`}</span>
            <Button type="button" variant="ghost" size="xs" onClick={() => onRetry?.(requestId)}><RotateCcwIcon />Retry</Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => onEdit?.(requestId)}><PencilIcon />Edit</Button>
            <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => onDiscard?.(requestId)}><XIcon />Discard</Button>
          </div>
        ) : !replyingTo && <MessageDeliveryStatus delivery={delivery ?? { stage: "sending" }} />}
      </MessageContent>
    </Message>
  );
}

const NO_AGENTS: ChatAgent[] = [];

/** The slot wait's words: Perry's own queue, before the message's stage on the computer means anything. */
const FREE_SLOT: [string, string] = ["Waiting for a free slot", "Your computer is running as many replies as it can. This one starts when one finishes."];

/**
 * Where the reply stands before its engine's turn has begun, as T3 Code says it: the engine's mark and
 * "Connecting to Claude". The one live region for it: the message it is for says nothing under its bubble meanwhile.
 */
function ReplyStage({ engine, label, detail, step, moving }: { engine?: EngineKind; label: string; detail: string; step: string; moving: boolean }) {
  "use memo";
  return <div className="pt-2" role="status" aria-live="polite" aria-atomic="true" data-reply-stage={step}>
    <WorkLogBlock>
      <WorkLogRow title={detail} data-step={step} icon={<ProviderIcon engine={engine} aria-hidden />}
        label={<span className={cn("block truncate", moving && "shimmer motion-reduce:shimmer-none")}>{label}</span>} />
    </WorkLogBlock>
  </div>;
}

/**
 * The reply on its way, from the moment its message is sent: "Working for 12s" (work.tsx, LiveWork) over where the
 * message is ("Connecting to Claude") until its engine's turn begins, then over the steps, every one a click away, so
 * none goes by unseen; then what has streamed of the words.
 */
export function ReplyInProgress({ streaming, fullText = streaming, work, workFrom, agents = NO_AGENTS, approving = false, unresponsive = false, waitingForSlot = false, since, stage, engine }: {
  streaming?: string; fullText?: string; work?: Turn; workFrom?: number; agents?: ChatAgent[]; approving?: boolean; unresponsive?: boolean;
  /** Not started: held in Perry's queue until its computer has a free slot. */
  waitingForSlot?: boolean;
  /** When the reply began: its message sent, or a slot freed for it (a slot wait is not working time). */
  since?: number;
  /** Where the message it is for is, until its engine's turn has begun. */
  stage?: MessageDelivery;
  /** The chat's engine, for a stage that does not name one. */
  engine?: EngineKind;
}) {
  "use memo";
  const before = stage && BEFORE_START.has(stage.stage) ? stage : undefined;
  // Waiting on something outside it: a free slot, or its engine's usage to reset.
  const paused = waitingForSlot || before?.stage === "held";
  // Over (its reply on its way to the page), held for the owner's approval, paused, or with its computer gone: not writing.
  const over = work?.finishedAt !== undefined;
  const busy = unresponsive || over || approving || paused;
  const writing = streaming !== undefined;
  // A typewriter tick changes only the words: the activity above them renders when it changes, not with each tick.
  const activity = useMemo(() => {
    if (work && over) return <WorkSummary work={work} state={work.status === "ok" ? "done" : "failed"} omitText={fullText} from={workFrom}><AgentRows agents={agents} /></WorkSummary>;
    const [label, detail] = waitingForSlot ? FREE_SLOT : before ? deliveryText(before, engine, true) : [STARTING.label, ""];
    // Its stage until the turn begins; "Thinking" when it has begun with nothing to show yet.
    const status = waitingForSlot || before || (!work && !writing)
      ? <ReplyStage engine={before?.engine ?? engine} label={label} detail={detail} moving={!busy}
        step={waitingForSlot ? "waiting-for-slot" : before ? before.stage : STARTING.label} />
      : undefined;
    return <LiveWork work={waitingForSlot ? undefined : work} state={unresponsive ? "unresponsive" : approving ? "waiting" : paused ? "paused" : "working"}
      omitText={fullText} from={workFrom} since={since} status={status}><AgentRows agents={agents} /></LiveWork>;
  }, [work, waitingForSlot, over, fullText, workFrom, agents, unresponsive, approving, since, before, engine, writing, busy, paused]);
  return (
    <div className="min-w-0 space-y-2" data-role="assistant" {...(unresponsive ? { "data-unresponsive": true } : writing ? { "data-streaming": true } : { "data-thinking": true })}>
      {activity}
      {writing && (
        <div>
          <div data-cite-text><Markdown text={streaming} streaming /></div>
          {!busy && <span className="mt-1 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/60 align-middle motion-reduce:animate-none" aria-hidden />}
        </div>
      )}
    </div>
  );
}
