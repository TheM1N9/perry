"use client";

import Link from "next/link";
import { ArchiveIcon, ArrowUpIcon, ChevronDownIcon, ClockIcon, PlayIcon, RotateCcwIcon, type LucideIcon } from "lucide-react";
import { useMemo, useState, type FormEvent, type MouseEvent as ReactMouseEvent } from "react";
import { toast } from "sonner";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { BoardAsk, BoardThread, BoardWaiting } from "@/convex/board";
import { ASK_AGAIN } from "@/convex/lib/plain";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useIsMac } from "@/hooks/use-shortcuts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { holdWithUndo, toastPlace, type HeldCall } from "../undo-remove";

/*
 * What the owner can answer a piece of work with, the same wherever it shows: a card, a row, the quick look, the item's
 * page, a task's own chat and the keyboard. Teal always means agreeing (Yes, Allow, Accept). What can wait out an Undo
 * (accepting a result, dropping a question, a reminder, archiving a goal) is held and sent once the Undo has run out;
 * the rest goes at once.
 */

/** What Retry tells a failed task: carry on, not start over. */
export const RETRY = "Try again. Keep what is already done and pick up where the last attempt stopped.";
export const GARBLED = "This question came through garbled.";

export type Answer = { id: string; label: string; agree?: boolean; icon?: LucideIcon; tip?: string } & (
  | { kind: "go"; href: string }
  /** Opens the quick look, where the whole of it is read and answered. */
  | { kind: "look" }
  /** `about`: the version of the question or result it answers, so words meant for one never go to the next. */
  | { kind: "write"; placeholder: string; about?: string; send: (text: string) => Promise<unknown>; sent: string }
  | { kind: "do"; act: () => Promise<unknown>; done: string }
  | { kind: "hold"; calls: HeldCall[]; done: string }
);

export type HeldAnswer = Extract<Answer, { kind: "hold" }>;
export type WriteAnswer = Extract<Answer, { kind: "write" }>;

/**
 * An approval is given only where all of it can be read. The card shows the request's title, so a command, a longer
 * request, or one with details of its own (who a message goes to, say) is allowed from the quick look instead.
 */
export const readWhole = (waiting: BoardWaiting) => {
  const title = waiting.text.trim();
  return !waiting.command && Boolean(title) && (waiting.need.details ?? "").trim() === title && waiting.need.question.toLowerCase().includes(title.toLowerCase());
};

const raw = (id: string) => id.slice(id.indexOf(":") + 1);
/** The task and version a question is answered by: its own first, then copies answered with it. */
const decisions = (waiting: BoardWaiting): Array<{ id: Id<"tasks">; version?: string }> => waiting.also?.length ? waiting.also : [{ id: raw(waiting.id) as Id<"tasks"> }];

/** A question in a sentence, then everything the agent wrote, folded: for a task's agent beside its chat. */
export function NeedQuestion({ need, className }: { need: BoardAsk; className?: string }) {
  return <div className={cn("space-y-1.5", className)} data-need>
    <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]" data-need-question>{need.question}</p>
    {need.details && <details className="text-xs text-muted-foreground" data-need-details>
      <summary className="min-h-8 w-fit cursor-pointer select-none py-1 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">Show details</summary>
      <p className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{need.details}</p>
    </details>}
  </div>;
}

/** Reads what an item asks of the owner and returns its answers; nothing when it asks nothing. */
export function useAnswers() {
  const { dashboardKey: key } = useSession();
  const decide = useMutation(api.approvals.decide);
  const answer = useMutation(api.tasks.answerFromDashboard);
  const drop = useMutation(api.taskDecisions.dropFromDashboard);
  const resolve = useMutation(api.tasks.resolveCompletionFromDashboard);
  const runNow = useMutation(api.jobs.runNow);
  return useMemo(() => {
    const dropping = (items: Array<{ id: Id<"tasks">; version?: string }>): HeldCall[] => items.flatMap((item, index) => item.version ? [{ path: "taskDecisions:dropFromDashboard", args: { key, id: item.id, version: item.version }, extra: index > 0 }] : []);
    const answersOf = (thread: BoardThread, waiting: BoardWaiting | undefined, open: string): Answer[] => {
      if (waiting?.kind === "approval") {
        const say = (approved: boolean) => async () => {
          if (!await decide({ key, id: raw(waiting.id) as Id<"approvals">, approved })) throw new Error("That request was already answered, or it expired.");
        };
        return [
          readWhole(waiting) ? { id: "allow", label: "Allow", agree: true, kind: "do", act: say(true), done: "Allowed. It's going ahead." }
            : { id: "review", label: "Review", kind: "look", tip: "Read the whole request, then allow it or not" },
          { id: "deny", label: "Don't allow", kind: "do", act: say(false), done: "Declined. It won't run." },
        ];
      }
      if (waiting?.id.startsWith("native-question:")) return [{ id: "answer", label: "Answer", kind: "go", href: waiting.href }];
      if (waiting) {
        const [own, ...copies] = decisions(waiting);
        // The answer is what counts: a copy that could not be dropped stays in Needs you, where it can be dropped by hand.
        const say = (text: string) => async () => {
          await answer({ key, id: own.id, answer: text, decisionVersion: own.version });
          await Promise.allSettled(copies.map((copy) => copy.version ? drop({ key, id: copy.id, version: copy.version }) : null));
        };
        const letGo = dropping([own, ...copies]);
        if (waiting.need.expired) return [
          { id: "again", label: "Ask again", kind: "do", act: say(ASK_AGAIN), done: "Perry will ask again before doing anything.", tip: "Perry checks it is still needed and asks for a new approval. This approves nothing." },
          ...(letGo.length ? [{ id: "drop", label: "Drop", kind: "hold" as const, calls: letGo, done: "Dropped. Perry won't ask about it again." }] : []),
        ];
        const reply: Answer = { id: "reply", label: "Reply", kind: "write", placeholder: "Reply…", about: waiting.text /* not its version, which a reminder changes */, send: (text) => say(text)(), sent: "Answered. It carries on." };
        // Words run together can't be agreed to: only the owner's own words answer them.
        return !waiting.need.yesNo || waiting.need.garbled ? [reply] : [
          { id: "yes", label: "Yes", agree: true, kind: "do", act: say("Yes."), done: "Answered yes. It carries on." },
          { id: "no", label: "No", kind: "do", act: say("No."), done: "Answered no." },
          reply,
        ];
      }
      if (thread.status === "review" && thread.reviewVersion) {
        const args = { key, id: raw(thread.id) as Id<"tasks">, version: thread.reviewVersion };
        return [
          { id: "accept", label: "Accept", agree: true, kind: "hold", calls: [{ path: "tasks:resolveCompletionFromDashboard", args: { ...args, action: "complete" } }], done: "Accepted. The task is done." },
          { id: "changes", label: "Ask for changes", kind: "write", placeholder: "What should change?", about: thread.reviewVersion, send: (changes) => resolve({ ...args, action: "continue", changes }), sent: "Sent. Perry carries on from the saved result." },
        ];
      }
      if (thread.fix) {
        const chat = thread.chatId ?? thread.sourceChatId;
        switch (thread.fix.action) {
          case "retry": return [{ id: "retry", label: "Retry", icon: RotateCcwIcon, kind: "do", act: () => answer({ key, id: raw(thread.id) as Id<"tasks">, answer: RETRY }), done: "Trying again from where it stopped.", tip: "Keeps what is done and picks up where it stopped." }];
          case "run": return [{ id: "run", label: "Run again", icon: PlayIcon, kind: "do", act: () => runNow({ key, id: raw(thread.id) as Id<"jobs"> }), done: `Running “${thread.title}” again.` }];
          case "chat": if (chat) return [{ id: "chat", label: "Open chat", kind: "go", href: `/chat/${chat}` }];
        }
        return [{ id: "open", label: "See what happened", kind: "go", href: open }];
      }
      if (thread.kind === "goal" && thread.progress?.idleDays !== undefined) return [
        { id: "archive", label: "Archive", icon: ArchiveIcon, kind: "hold", calls: [{ path: "dashboard:archiveGoal", args: { key, id: raw(thread.id), archived: true } }], done: `Archived “${thread.title}”.` },
      ];
      return [];
    };
    /** The box under an opened item: what its answers write, or, for work that failed, how to try again differently. */
    const boxOf = (thread: BoardThread, answers: Answer[]): WriteAnswer | undefined => answers.find((item): item is WriteAnswer => item.kind === "write")
      ?? (thread.fix?.action === "retry" ? { id: "retry-with", label: "Retry with changes", kind: "write", placeholder: "Say what to do differently, then retry…", about: String(thread.finishedAt ?? thread.updatedAt), send: (text) => answer({ key, id: raw(thread.id) as Id<"tasks">, answer: text }), sent: "Trying again with your changes." } : undefined);
    /** Letting a question go, or being asked later: for where there is room beside its answers. */
    const later = (waiting: BoardWaiting | undefined) => {
      const items = waiting && waiting.kind === "question" && !waiting.id.startsWith("native-question:") ? decisions(waiting).filter((item) => item.version) : [];
      return items.length ? {
        drop: { id: "drop", label: "Drop", kind: "hold", calls: dropping(items), done: "Dropped. Perry won't ask about it again." } satisfies HeldAnswer,
        remind: (until: number, when: string): HeldAnswer => ({
          id: "remind", label: when, kind: "hold", done: `Perry will ask again ${when.toLowerCase()}.`,
          calls: items.map((item, index) => ({ path: "taskDecisions:snoozeFromDashboard", args: { key, id: item.id, version: item.version, until }, extra: index > 0 })),
        }),
      } : undefined;
    };
    return { answersOf, boxOf, later };
  }, [key, decide, answer, drop, resolve, runNow]);
}
export type Answers = ReturnType<typeof useAnswers>;

const FAILED: Record<string, string> = { accept: "Couldn't accept it", drop: "Couldn't drop it", remind: "Couldn't set the reminder", archive: "Couldn't archive it" };

/**
 * Carry an answer out, with a toast for how it went. Resolves to whether it went through; a held one counts at once,
 * since its card is hidden until the Undo has run out, and `onBack` hears of one that was undone or refused after all.
 */
export function useCarryOut() {
  const client = useConvex();
  return useMemo(() => async (item: string, answer: Extract<Answer, { kind: "do" | "hold" }>, onBack?: () => void): Promise<boolean> => {
    if (answer.kind === "hold") {
      holdWithUndo(client, { id: item, hides: [item, ...answer.calls.flatMap((call) => call.extra ? [`task:${call.args.id}`] : [])], calls: answer.calls, message: answer.done, failed: FAILED[answer.id] ?? "That didn't go through", onUndo: onBack, onFailed: onBack, ...toastPlace() });
      return true;
    }
    try { await answer.act(); } catch (cause) { toast.error(errorText(cause), toastPlace()); return false; }
    toast.success(answer.done, toastPlace());
    return true;
  }, [client]);
}

/** One answer as a button. `onPress` carries it out (or opens the box to write in); a link goes by itself. */
export function AnswerButton({ answer, onPress, onGo, size = "xs", busy = false, disabled = false, quiet = false }: { answer: Answer; onPress: (event: ReactMouseEvent) => void; /** An answer that is a link was followed. */ onGo?: (event: ReactMouseEvent) => void; size?: "xs" | "sm"; busy?: boolean; /** Another answer is on its way. */ disabled?: boolean; quiet?: boolean }) {
  const Icon = answer.icon;
  const shared = { size, variant: answer.agree ? "default" : quiet ? "ghost" : "outline", title: answer.tip, "data-quick": answer.id } as const;
  if (answer.kind === "go") return <Button {...shared} nativeButton={false} render={<Link href={answer.href} scroll={false} onClick={onGo} />}>{answer.label}</Button>;
  return <Button {...shared} disabled={busy || disabled} aria-busy={busy || undefined} onClick={onPress}>{busy ? <Spinner /> : Icon && <Icon />}{answer.label}</Button>;
}

/** What was typed and not sent, by item, so closing the box or the card moving loses nothing. Sending removes it; the oldest goes past 30. */
const drafts = new Map<string, { text: string; about?: string }>();
export const keptDraft = (id: string) => drafts.get(id);
export function keepDraft(id: string, text: string, about?: string) {
  drafts.delete(id);
  if (text.trim()) drafts.set(id, { text, about });
  if (drafts.size > 30) drafts.delete(drafts.keys().next().value!);
}

/** Keys a box, so one for another question starts empty. */
export const boxKey = (answer: WriteAnswer) => `${answer.id}:${answer.about ?? ""}`;

/** A few words back, written where the question is: ⌘↵ sends, Esc closes the box and keeps the words. `dock`: the box at the foot of an opened item, always there. */
export function WriteBox({ id, answer, onSending, onSent, onCancel, autoFocus = false, dock = false, className }: {
  id: string; answer: WriteAnswer; /** Just before it goes: its card may have moved on by the time the send is confirmed. */ onSending?: () => void; onSent?: () => void; onCancel?: () => void; autoFocus?: boolean; dock?: boolean; className?: string;
}) {
  const draft = `${id}:${answer.id}`;
  const [text, setText] = useState(() => { const kept = drafts.get(draft); return kept && kept.about === answer.about ? kept.text : ""; });
  const [sending, setSending] = useState(false);
  const mac = useIsMac();
  const send = async () => {
    const said = text.trim();
    if (!said || sending) return;
    setSending(true);
    onSending?.();
    try {
      await answer.send(said);
      drafts.delete(draft);
      setText("");
      toast.success(answer.sent, toastPlace());
      onSent?.();
    } catch (cause) { toast.error(errorText(cause), toastPlace()); }
    setSending(false);
  };
  const box = <Textarea aria-label={answer.label} placeholder={answer.placeholder} value={text} maxLength={3500} readOnly={sending} autoFocus={autoFocus} rows={dock ? 1 : 2}
    className={cn("max-h-48 resize-none text-base md:text-sm", dock ? "min-h-9 border-0 bg-transparent px-2.5 py-2 shadow-none dark:bg-transparent" : "min-h-14 bg-background px-2 py-1.5")}
    onChange={(event) => { setText(event.target.value); keepDraft(draft, event.target.value, answer.about); }}
    onKeyDown={(event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); }
      // Escape while composing (an input method) is the composition's own.
      if (event.key === "Escape") { event.stopPropagation(); if (event.nativeEvent.isComposing) return; event.preventDefault(); if (onCancel) onCancel(); else event.currentTarget.blur(); }
    }} />;
  const form = { "data-write": answer.id, onSubmit: (event: FormEvent) => { event.preventDefault(); void send(); } };
  if (dock) return <form {...form} className={cn("rounded-xl border border-input bg-card p-1 dark:bg-popover", className)}>
    {box}
    <div className="flex items-center justify-end gap-1.5 px-0.5 pb-0.5">
      <Kbd className="pointer-coarse:hidden">{mac ? "⌘↵" : "Ctrl ↵"}</Kbd>
      <Button type="submit" size="icon-xs" aria-label="Send" title="Send" disabled={!text.trim() || sending} aria-busy={sending || undefined}>{sending ? <Spinner /> : <ArrowUpIcon />}</Button>
    </div>
  </form>;
  return <form {...form} className={cn("space-y-1.5", className)}>
    {box}
    <div className="flex items-center gap-1">
      <Button type="submit" size="xs" disabled={!text.trim() || sending} aria-busy={sending || undefined}>{sending && <Spinner />}Send</Button>
      {onCancel && <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={onCancel}>Cancel</Button>}
    </div>
  </form>;
}

/** Remind me, with when; and Drop. Beside a question's answers where there is room for them. */
export function LaterButtons({ later, onPick }: { later: ReturnType<Answers["later"]>; onPick: (answer: HeldAnswer) => void }) {
  if (!later) return null;
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" className="gap-1.5 text-muted-foreground" data-remind />}><ClockIcon />Remind me<ChevronDownIcon className="size-3!" /></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-40">
        {reminders().map(({ when, until }) => <DropdownMenuItem key={when} onClick={() => onPick(later.remind(until, when))}>{when}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    <Button size="sm" variant="ghost" className="text-muted-foreground" data-quick="drop" onClick={() => onPick(later.drop)}>Drop</Button>
  </>;
}

/** When to be asked again: this evening while there is still some, tomorrow morning, a week from now. */
export function reminders(now = Date.now()): Array<{ when: string; until: number }> {
  const at = (days: number, hour: number) => { const day = new Date(now); day.setDate(day.getDate() + days); day.setHours(hour, 0, 0, 0); return day.getTime(); };
  return [
    ...(at(0, 18) - now > 3_600_000 ? [{ when: "This evening", until: at(0, 18) }] : []),
    { when: "Tomorrow", until: at(1, 9) },
    { when: "Next week", until: at(7, 9) },
  ];
}
