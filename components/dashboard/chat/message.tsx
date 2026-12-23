"use client";

import { BrainIcon, CheckIcon, CircleAlertIcon, Clock3Icon, CopyIcon, FilePlusIcon, GitBranchIcon, PencilIcon, RefreshCwIcon, RotateCcwIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { Fragment, memo, useLayoutEffect, useMemo, type ReactNode } from "react";
import { useTypewriter } from "@/hooks/use-typewriter";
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
import { AttachmentList, type Attachment } from "./attachments";
import { Markdown } from "./markdown";
import { MediaGroup, skipFromStart, skipWhileAway } from "./message-media";
import { QueueRemoveButton } from "./queue-remove-button";
import { LiveWork, WorkSummary, type Turn } from "./work";
import { WorkLogBlock, WorkLogRow } from "./work-log";
import { ProviderIcon } from "../provider-icon";
import { ReactionBadges, ReactionPicker } from "./reactions";
import { BEFORE_START, MessageDeliveryStatus, deliveryText } from "./message-delivery";
import { useLiveReply, type LiveSource } from "./use-live-reply";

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
 * A saved reply stops being styled, laid out and painted once it has been scrolled out of view (content-visibility,
 * skipWhileAway in message-media.tsx, which does the same for a picture or collage in a bubble of yours), so
 * a chat of hundreds of loaded messages costs a streamed tick or a resize only what is in view
 * (pingdotgg/t3code#42582). It is drawn in full first and given content-visibility only once out of view: Chrome lays
 * out an element that gets it at its placeholder height and leaves it unpainted for a frame, which on screen is a blank
 * flash and a jump. Out of view it keeps its last drawn height, and Chrome draws it again before it scrolls back in.
 * Only the reply's body, full width: the actions below it sit outside the row's box (-ml-2) and would be clipped, and a
 * bubble of yours is as wide as its words, which a skipped box has none of. The reply being written is never one.
 */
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
  if (message.role !== "user") return <ReplyRow message={message} work={work} agents={agents} assistant={assistant} latest={latest} canRegenerate={canRegenerate} canBranch={canBranch}
    busy={busy} onRegenerate={onRegenerate} onBranch={onBranch} onSaveNote={onSaveNote} onReact={onReact} />;
  // Not in the history until its reply saves it, so there is nothing yet to edit or branch from.
  const saved = !message.pending;
  return (
    <Message id={message.attachmentKey ? `message-${message.attachmentKey}` : undefined} data-message-id={message.id} align="end" data-role="user">
      <MediaGroup>
      <MessageContent className="gap-1">
        <h3 className="sr-only">You said</h3>
        <Bubble align="end" variant="muted" className="max-w-[85%]">
          <BubbleContent className="rounded-3xl px-4 py-2.5 text-md [overflow-wrap:anywhere]">
            <div data-cite-text data-message-text><Markdown text={message.text} skills={skills} /></div>
            <AttachmentList attachments={message.attachments} align="end" />
          </BubbleContent>
        </Bubble>
        {!replyingTo && <MessageDeliveryStatus delivery={message.delivery} />}
        {/* Waiting in the queue it is under Up next (up-next.tsx); here only while it waits behind nothing (dashboard.QueuedTurn, now). */}
        {message.queued && <QueueRemoveButton queued={message.queued} />}
        <MessageFooter className="flex-wrap gap-x-2 gap-y-1 px-0 font-normal">
          <div className="flex items-center gap-0.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/message:opacity-100 group-focus-within/message:opacity-100">
            <time className="nums mr-1 text-xs text-muted-foreground" dateTime={new Date(message.createdAt).toISOString()} title={fullDate(message.createdAt)}>
              {timeOf(message.createdAt)}
            </time>
            <CopyAction text={message.text} />
            {saved && onReact && <ReactionPicker current={message.reactions?.owner} onChange={(emoji) => onReact(message, emoji)} />}
            {canEdit && saved && <Action label="Edit and resend" disabled={busy} onClick={() => onEdit(message)}><PencilIcon /></Action>}
            {saved && canBranch && <Action label="Branch into a new chat" disabled={busy} onClick={() => onBranch(message)}><GitBranchIcon /></Action>}
          </div>
          <ReactionBadges {...message.reactions} assistant={assistant} onChange={saved && onReact ? (emoji) => onReact(message, emoji) : undefined} />
        </MessageFooter>
      </MessageContent>
      </MediaGroup>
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
      <MediaGroup>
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
      </MediaGroup>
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

/** Where the reply on its way stands, as its working row shows it. */
export type ReplyState = {
  work?: Turn; workFrom?: number; agents?: ChatAgent[]; approving?: boolean; unresponsive?: boolean;
  /** Not started: held in Perry's queue until its computer has a free slot. */
  waitingForSlot?: boolean;
  /** When the reply began: its message sent, or a slot freed for it (a slot wait is not working time). */
  since?: number;
  /** Where the message it is for is, until its engine's turn has begun. */
  stage?: MessageDelivery;
  /** The chat's engine, for a stage that does not name one. */
  engine?: EngineKind;
};

/**
 * What the reply on its way shows above its words ("Working for 12s" and its steps, or its stage), and whether it has
 * stopped writing for now (`held`). Nothing for a saved reply (`state` undefined).
 */
function useReplyActivity(state: ReplyState | undefined, writing: boolean, fullText: string | undefined) {
  const { work, workFrom, agents = NO_AGENTS, approving = false, unresponsive = false, waitingForSlot = false, since, stage, engine } = state ?? {};
  const live = state !== undefined;
  const before = stage && BEFORE_START.has(stage.stage) ? stage : undefined;
  // Waiting on something outside it: a free slot, or its engine's usage to reset.
  const paused = waitingForSlot || before?.stage === "held";
  // Over (its reply on its way to the page), held for the owner's approval, paused, or with its computer gone: not writing.
  const over = work?.finishedAt !== undefined;
  const held = unresponsive || over || approving || paused;
  // A typewriter tick changes only the words: the activity above them renders when it changes, not with each tick.
  const activity = useMemo(() => {
    if (!live) return null;
    if (work && over) return <WorkSummary work={work} state={work.status === "ok" ? "done" : "failed"} omitText={fullText} from={workFrom} agents={agents} />;
    const [label, detail] = waitingForSlot ? FREE_SLOT : before ? deliveryText(before, engine, true) : [STARTING.label, ""];
    // Its stage until the turn begins; "Thinking" when it has begun with nothing to show yet.
    const status = waitingForSlot || before || (!work && !writing)
      ? <ReplyStage engine={before?.engine ?? engine} label={label} detail={detail} moving={!held}
        step={waitingForSlot ? "waiting-for-slot" : before ? before.stage : STARTING.label} />
      : undefined;
    return <LiveWork work={waitingForSlot ? undefined : work} state={unresponsive ? "unresponsive" : approving ? "waiting" : paused ? "paused" : "working"}
      omitText={fullText} from={workFrom} since={since} status={status} agents={agents} />;
  }, [live, work, waitingForSlot, over, fullText, workFrom, agents, unresponsive, approving, since, before, engine, writing, held, paused]);
  return { activity, held };
}

/** The cursor at the end of the words while they are being written. */
const CURSOR = <span className="mt-1 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/60 align-middle motion-reduce:animate-none" aria-hidden />;

/**
 * A reply's words. While it is written (`live`), they are revealed at a steady pace (useTypewriter) and the page follows
 * them: a tick of that renders only this and the last block of the words, not the row around it.
 */
function ReplyText({ text, live, held }: { text?: string; live?: Pick<LiveSource, "conversationId" | "onContentChange">; held: boolean }) {
  "use memo";
  const shown = useTypewriter(live ? text ?? "" : "", live?.conversationId);
  const onContentChange = live?.onContentChange;
  // The page follows the reply as it is revealed, not as it lands: that is what the reader is reading.
  useLayoutEffect(() => { onContentChange?.(); }, [shown, onContentChange]);
  // No words yet: nothing, kept mounted so the first ones are revealed like the rest.
  if (text === undefined) return null;
  return <div data-cite-text data-message-text={live ? undefined : true}>
    <Markdown text={live ? shown : text} streaming={Boolean(live)} />
    {live && !held && CURSOR}
  </div>;
}

/**
 * The reply on its way, from the moment its message is sent: "Working for 12s" (work.tsx, LiveWork) over where the
 * message is ("Connecting to Claude") until its engine's turn begins, then over the steps, every one a click away, so
 * none goes by unseen; then what has streamed of the words.
 */
export function ReplyInProgress({ streaming, fullText = streaming, ...state }: ReplyState & { streaming?: string; fullText?: string }) {
  "use memo";
  const writing = streaming !== undefined;
  const { activity, held } = useReplyActivity(state, writing, fullText);
  return (
    <div className="min-w-0 space-y-2" data-role="assistant" {...(state.unresponsive ? { "data-unresponsive": true } : writing ? { "data-streaming": true } : { "data-thinking": true })}>
      <MediaGroup>
      {activity}
      {writing && (
        <div>
          <div data-cite-text><Markdown text={streaming} streaming /></div>
          {!held && CURSOR}
        </div>
      )}
      </MediaGroup>
    </div>
  );
}

/**
 * One of the assistant's replies, from its first word to long after it is saved: `live` while it is being written,
 * `message` once it is. The chat keeps the same row (the same key, chat-screen.tsx) as the one becomes the other, so
 * what was drawn while it streamed stays: its blocks of words, highlighted code, pictures, and a picture open in the
 * viewer. A new row in its place was a 100 to 250 ms frame at the end of a long reply (artifacts/t3-speed).
 */
export const ReplyRow = memo(function ReplyRow({ message, live, away = false, work, agents, assistant, latest = false, canRegenerate = false, canBranch = true, busy = false, onRegenerate, onBranch, onSaveNote, onReact }: {
  /** The saved reply; while `live` is set it is not read. */
  message?: ChatMessage;
  /** Mounted out of view, above what is read: skipped from the start (skipFromStart). */
  away?: boolean;
  live?: ReplyState & LiveSource;
  /** The run that wrote this reply, when it took steps: "Worked for 46s" above it. */
  work?: Turn;
  agents?: ChatAgent[];
  assistant: string;
  latest?: boolean;
  canRegenerate?: boolean;
  canBranch?: boolean;
  busy?: boolean;
  onRegenerate?: (message: ChatMessage) => void;
  onBranch?: (message: ChatMessage) => void;
  onSaveNote?: (message: ChatMessage) => void;
  onReact?: (message: ChatMessage, emoji: string) => Promise<void>;
}) {
  "use memo";
  const current = useLiveReply(live);
  const writing = current !== undefined;
  const { activity, held } = useReplyActivity(live, writing, current);
  const saved = !live && message !== undefined ? message : undefined;
  const text = live ? current : saved?.text;
  return (
    // Message's own box, but grouped as `reply`, not `message`: the page's `group-has-*/message` rules made each node
    // added to a reply being written restyle all of it (a :has() over every descendant), 30 ms a block at 40,000 characters.
    <div data-slot="message" data-align="start" className="group/reply relative flex w-full min-w-0 gap-2 text-sm"
      id={saved?.attachmentKey ? `message-${saved.attachmentKey}` : undefined} data-message-id={saved?.id} data-role="assistant"
      {...(live ? { "data-live-reply": live.conversationId, ...(live.unresponsive ? { "data-unresponsive": true } : writing ? { "data-streaming": true } : { "data-thinking": true }) } : undefined)}>
      <MediaGroup>
      <MessageContent className="gap-1">
        <h3 className="sr-only">{`${assistant} said`}</h3>
        {/* The same classes and the same children whether live or saved: a change to them at the hand-over restyled every
            node of a long reply (a sibling's :last-child, a class with a child rule), 30 to 60 ms. */}
        <div ref={saved ? away ? skipFromStart : skipWhileAway : undefined} className={cn("w-full min-w-0", REMEMBERED_HEIGHT)}>
          {live ? activity : work && <WorkSummary work={work} state={work.status === "ok" ? "done" : "failed"} omitText={text} agents={agents} />}
          <ReplyText text={text} live={live} held={held} />
          {saved && <AttachmentList attachments={saved.attachments} />}
          {saved?.memories && saved.memories.length > 0 && <FromMemory memories={saved.memories} />}
        </div>
        <MessageFooter className="flex-wrap gap-x-2 gap-y-1 px-0 font-normal" hidden={!saved}>
          {saved && <><div className={cn(
            "-ml-2 flex items-center gap-0.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/reply:opacity-100 group-focus-within/reply:opacity-100",
            latest && "[@media(hover:hover)]:opacity-100",
          )}>
            <CopyAction text={saved.text} />
            {!saved.pending && onReact && <ReactionPicker current={saved.reactions?.owner} onChange={(emoji) => onReact(saved, emoji)} />}
            {canRegenerate && !saved.pending && onRegenerate && <Action label="Regenerate reply" disabled={busy} onClick={() => onRegenerate(saved)}><RefreshCwIcon /></Action>}
            {!saved.pending && canBranch && onBranch && <Action label="Branch into a new chat" disabled={busy} onClick={() => onBranch(saved)}><GitBranchIcon /></Action>}
            {!saved.pending && onSaveNote && <Action label="Save as note" onClick={() => onSaveNote(saved)}><FilePlusIcon /></Action>}
            <time className="nums ml-1 text-xs text-muted-foreground" dateTime={new Date(saved.createdAt).toISOString()} title={fullDate(saved.createdAt)}>
              {timeOf(saved.createdAt)}
            </time>
          </div>
          <ReactionBadges {...saved.reactions} assistant={assistant} onChange={!saved.pending && onReact ? (emoji) => onReact(saved, emoji) : undefined} /></>}
        </MessageFooter>
      </MessageContent>
      </MediaGroup>
    </div>
  );
});
