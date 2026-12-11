/**
 * One piece of the Board's work (board.thread), read only, as the desktop's Board pane shows it
 * (components/dashboard/screens/board-item.tsx, ItemPage; board-actions.tsx): its name and how it stands, live while it works,
 * what was asked, the engine and computer, and what it did in its latest run. What can be done with it from a phone:
 * Stop (asked first), Add a note to a running task (tasks.steerFromDashboard, the desktop's update box) or to a
 * running reply (dashboard.sendChat, which joins the reply), Answer, Accept or ask for changes to a result, Run now
 * and Skip for a schedule, Try again after a failure, and Open the chat. Making and changing tasks and schedules
 * stays on the computer. The note's box stays above the keyboard (KeyboardScroll).
 */
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, TextInput, View } from "react-native";
import { functionName } from "@/client/backend";
import { useConvex, useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { BoardThread, BoardView, FeedItem, ThreadView } from "@/convex/board";
import type { ModelOption } from "@/convex/lib/commands";
import { ENGINE_LABELS, parseModelKey } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { useAsk } from "~/board/ask";
import { Action } from "~/board/button";
import { KeyboardScroll } from "~/board/scroll";
import { nextWords } from "~/board/rows";
import { useSteady } from "~/board/motion";
import { Elapsed, took } from "~/board/tick";
import { newRequestId } from "~/chats/outbox";
import { RunSteps } from "~/chats/work";
import { usePerry } from "~/perry/provider";
import { computerName } from "~/perry/server";
import { useUnsent } from "~/perry/unsent";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { ConnectionBanner, Empty } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** What Try again tells a failed task: carry on, not start over (the desktop's Retry, board-answers.tsx). */
const RETRY = "Try again. Keep what is already done and pick up where the last attempt stopped.";
/** What Ask for changes can hold: Perry's 4000 characters, less the words it puts before them (tasks.ts). */
const CHANGES_MAX = 3652;
/** A note to a running task or reply. */
const NOTE_MAX = 4000;

const NOUN: Record<BoardThread["kind"], string> = { chat: "Chat", task: "Task", job: "Schedule", heartbeat: "Schedule", watch: "Page watch", goal: "Goal", agent: "Agent" };

const BOARD = functionName(api.board.get);

export default function WorkItem() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const { session } = usePerry();
  const key = session!.server.key;
  const client = useConvex();
  const view = useOptionalQuery(api.board.thread, { key, id });
  // Until its own page comes (one the Board asked ahead comes at once), the Board's row for it: its name and how it
  // stands, in the places the page puts them.
  const listed = view.value === undefined ? (client.snapshot(BOARD, { key }).value as BoardView | undefined)?.threads.find((each) => each.id === id) : undefined;
  const thread = view.value?.thread ?? listed;
  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: thread ? NOUN[thread.kind] : "" }} />
      <KeyboardScroll>
        <ConnectionBanner />
        {view.unavailable && !view.value && listed ? <Head thread={listed} /> : null}
        {view.unavailable && !view.value ? <Empty title="Can't open this" message="Perry can't show this work right now. Try again in a moment." />
          : view.value === undefined ? listed ? <Head thread={listed} /> : null
            : !view.value || !view.value.thread ? <Empty title="It's gone" message="This work is no longer on the Board." />
              : <Item view={view.value} thread={view.value.thread} serverKey={key} />}
      </KeyboardScroll>
    </View>
  );
}

/** Its name and how it stands, at the top of the page. */
function Head({ thread }: { thread: BoardThread }) {
  return (
    <View testID="work-item" className="gap-1.5">
      <Text selectable className="font-t3-bold text-2xl text-foreground">{thread.title}</Text>
      <Standing thread={thread} />
      {thread.now && thread.status !== "failed" ? <Text selectable className="text-sm text-foreground-secondary">{thread.now}</Text> : null}
      {thread.status === "failed" && thread.fix ? <Text selectable className="text-sm text-danger-foreground">{thread.fix.reason}</Text> : null}
    </View>
  );
}

/**
 * The engine and model as the desktop's composer names them ("Grok Build · Grok Fast"), not Perry's model key. The
 * effort is left out: Perry's record of it comes and goes as a run ends, and the engine should read the same throughout.
 */
function engineWords(holder: BoardThread["holder"], models: ModelOption[] | undefined): string | undefined {
  if (!holder?.engine && !holder?.model) return undefined;
  const [modelKey = ""] = (holder.model ?? "").split(" · ");
  const { engine = holder.engine, id } = parseModelKey(modelKey);
  const named = id ? models?.find((model) => model.id === id || model.id === modelKey)?.name ?? id : undefined;
  return [engine ? ENGINE_LABELS[engine] ?? engine : undefined, named].filter(Boolean).join(" · ");
}

function Item({ view, thread, serverKey }: { view: ThreadView; thread: BoardThread; serverKey: string }) {
  const raw = thread.id.slice(thread.id.indexOf(":") + 1);
  const models = useOptionalQuery(api.models.options, thread.holder?.model ? { key: serverKey } : "skip").value?.models;
  const engine = engineWords(thread.holder, models);
  // What it did this time: the latest run's steps; nothing from earlier runs either (their errors and replies included).
  const latest = [...view.feed].reverse().find((item) => item.kind === "run");
  const earlier = (item: (typeof view.feed)[number]) => Boolean(latest) && item !== latest && (item.kind === "run" || (item.id.startsWith("run:") && !item.id.startsWith(`${latest!.id}:`)));
  const feed = thread.kind === "chat" && latest ? view.feed.slice(view.feed.indexOf(latest)) : view.feed.filter((item) => !earlier(item));
  // Said after Ask for changes sent, kept here: the box goes once the task carries on. Only for the result it was sent
  // about: once a newer result is up for review, it says nothing more.
  const [changed, setChanged] = useState<{ text: string; version: string } | null>(null);
  if (changed && thread.status === "review" && thread.reviewVersion !== changed.version) setChanged(null);
  const running = thread.status === "working" || thread.status === "waiting";
  return (
    <>
      <Head thread={thread} />
      <Actions view={view} thread={thread} raw={raw} serverKey={serverKey} />
      <Section title="What was asked"><Clamp text={thread.ask || thread.title} /></Section>
      {engine || thread.holder?.machine ? (
        <ListSection>
          {engine ? <Fact label="Engine" value={engine} /> : null}
          {engine && thread.holder?.machine ? <View className="ml-4 h-px bg-border-subtle" /> : null}
          {thread.holder?.machine ? <Fact label="Computer" value={computerName(thread.holder.machine)} /> : null}
        </ListSection>
      ) : null}
      {view.plan?.length ? (
        <Section title="Plan">
          {view.plan.map((step, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a plan's steps never reorder and two may read alike
            <Text key={index} className={`text-sm ${step.status === "done" ? "text-foreground-muted line-through" : "text-foreground"}`}>{step.status === "done" ? "✓ " : "· "}{step.title}</Text>
          ))}
        </Section>
      ) : null}
      <Section title="What it did">
        {feed.length === 0 ? <Text className="text-sm text-foreground-muted">Nothing yet.</Text> : null}
        {feed.map((item) => item.kind === "run" ? <RunItem key={item.id} item={item} serverKey={serverKey} /> : <FeedLine key={item.id} item={item} />)}
      </Section>
      {thread.canSteer && thread.kind === "task" ? <Note label="Add a note" placeholder="Tell Perry something as it works…" sent="Sent. Perry reads it as it works." max={NOTE_MAX}
        send={(text, requestId) => ({ kind: "steer", id: raw as Id<"tasks">, text, requestId })} /> : null}
      {thread.kind === "chat" && thread.chatId && running ? <Note label="Add a note" placeholder="Tell Perry something for this reply…" sent="Sent. Perry takes it into this reply." max={NOTE_MAX}
        send={(text, requestId) => ({ kind: "chat", id: thread.chatId as Id<"conversations">, text, requestId })} /> : null}
      {thread.status === "review" && thread.reviewVersion ? <Note label="Ask for changes" placeholder="What should change?" sent="Sent. Perry carries on from the saved result." max={CHANGES_MAX} onSent={(text) => setChanged({ text, version: thread.reviewVersion! })}
        send={(text) => ({ kind: "changes", id: raw as Id<"tasks">, text, version: thread.reviewVersion! })} />
        : changed ? <Text accessibilityLiveRegion="polite" className="px-1 text-sm text-foreground-muted">{changed.text}</Text> : null}
    </>
  );
}

/** How it stands: working for how long, done and how long it took, failed, waiting on you, or when it starts. */
function Standing({ thread }: { thread: BoardThread }) {
  const tone = thread.status === "failed" ? "text-danger-foreground" : thread.status === "waiting" ? "text-warning-foreground" : thread.status === "working" ? "text-primary-text" : "text-foreground-muted";
  if (thread.status === "working") return <Elapsed testID="work-standing" since={thread.startedAt} prefix="Working for" className={`font-t3-medium text-sm tabular-nums ${tone}`} />;
  const words = thread.status === "done" || thread.status === "failed"
    ? `${thread.label}${thread.finishedAt !== undefined ? took(thread.startedAt, thread.finishedAt) : ""}`
    : thread.status === "queued" || thread.nextAt !== undefined ? nextWords(thread) : thread.label;
  return <Text testID="work-standing" className={`font-t3-medium text-sm ${tone}`}>{words}</Text>;
}

/**
 * Whether Stop applies: a task that is going or waits its turn, or a reply (a chat's, or a schedule's run) still going.
 * One already stopping, finishing, or only waiting for an engine's limit to reset has nothing to stop.
 */
function stoppable(thread: BoardThread): boolean {
  const isJob = thread.kind === "job" || thread.kind === "heartbeat";
  if (thread.kind === "task") return thread.status === "working" || thread.status === "waiting" || thread.status === "queued" || (thread.status === "blocked" && thread.label !== "Tracked");
  return (thread.kind === "chat" || isJob) && Boolean(thread.chatId)
    && (thread.status === "working" || thread.status === "waiting" || (thread.status === "blocked" && !["Stopping", "Finishing", "Not running", "Waiting for reset"].includes(thread.label)));
}

type Act = { label: string; tone?: "primary" | "danger" | "secondary"; run: () => void | Promise<unknown>; done?: string };

function Actions({ view, thread, raw, serverKey }: { view: ThreadView; thread: BoardThread; raw: string; serverKey: string }) {
  const { connection } = usePerry();
  const offline = connection.status !== "online";
  const [ask, sheet] = useAsk();
  const stopChat = useMutation(api.dashboard.stopChat);
  const cancelTask = useMutation(api.dashboard.cancelTask);
  const runNow = useMutation(api.jobs.runNow);
  const runMissed = useMutation(api.pause.runMissedNow);
  const skipMissed = useMutation(api.pause.skip);
  const answer = useMutation(api.tasks.answerFromDashboard);
  const resolve = useMutation(api.tasks.resolveCompletionFromDashboard);
  const isJob = thread.kind === "job" || thread.kind === "heartbeat";
  const pause = useOptionalQuery(api.pause.status, isJob ? { key: serverKey } : "skip").value;
  const missed = isJob ? pause?.missed.find((item) => item.id === raw) : undefined;
  // The action on its way, by its label.
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ tone: "quiet" | "error"; text: string } | null>(null);
  // A Stop on its way says so on its button; where it then stands shows in the line under the title, once.
  const sending = useSteady(busy !== null && busy !== "Stop");
  // Where it stands now, for a confirmation answered after the item moved on.
  const latest = useRef(thread);
  useEffect(() => { latest.current = thread; }, [thread]);

  const perform = (act: Act) => {
    if (busy !== null) return;
    setBusy(act.label);
    setSaid(null);
    void Promise.resolve().then(act.run)
      .then(() => { if (act.done) setSaid({ tone: "quiet", text: act.done }); })
      .catch((cause: unknown) => setSaid({ tone: "error", text: errorText(cause) }))
      .finally(() => setBusy(null));
  };

  const acts: Act[] = [];
  const asking = view.feed.find((item) => item.kind === "approval" || item.kind === "question");
  if (thread.status === "waiting" && thread.kind === "task" && thread.question) {
    acts.push({ label: "Answer", tone: "primary", run: () => router.push({ pathname: "/ask/[id]", params: { id: `question:${raw}` } }) });
  } else if (thread.status === "waiting" && thread.chatId) {
    const param = asking?.id.startsWith("approval:") ? { approval: asking.id.slice("approval:".length) } : asking?.id.startsWith("native-question:") ? { question: asking.id.slice("native-question:".length) } : {};
    acts.push({ label: "Answer", tone: "primary", run: () => router.push({ pathname: "/chat/[id]", params: { id: thread.chatId!, from: "work", ...param } }) });
  }
  if (thread.status === "review" && thread.reviewVersion) {
    const version = thread.reviewVersion;
    acts.push({ label: "Accept", tone: "primary", run: () => resolve({ key: serverKey, id: raw as Id<"tasks">, version, action: "complete" }), done: "Accepted. The task is done." });
  }
  if (missed) {
    acts.push({
      label: "Run now", tone: "primary", done: `Running ${thread.title} now.`,
      // False: it no longer waits, run or skipped elsewhere.
      run: async () => { if (!await runMissed({ key: serverKey, id: missed.id })) throw new Error("It isn't waiting any more: it was run or skipped already."); },
    });
    acts.push({ label: "Skip", run: async () => { if (!await skipMissed({ key: serverKey, id: missed.id })) throw new Error("It isn't waiting any more: it was run or skipped already."); }, done: "Skipped. It runs again at its next time." });
  } else if (isJob && thread.status !== "working" && thread.status !== "waiting") {
    acts.push({ label: thread.status === "failed" ? "Run again" : "Run now", tone: thread.status === "failed" ? "primary" : "secondary", run: () => runNow({ key: serverKey, id: raw as Id<"jobs"> }), done: `Running ${thread.title} now.` });
  }
  if (thread.kind === "task" && thread.status === "failed" && thread.fix?.action === "retry") {
    acts.push({ label: "Try again", tone: "primary", run: () => answer({ key: serverKey, id: raw as Id<"tasks">, answer: RETRY }), done: "Trying again from where it stopped." });
  }
  if (stoppable(thread)) {
    acts.push({
      label: "Stop", tone: "danger",
      run: () => ask({
        title: thread.kind === "task" ? "Stop this task?" : "Stop this reply?",
        message: thread.kind === "task" ? `Perry stops working on “${thread.title}”. What it already did stays done.` : "Perry stops the reply. What it already wrote stays.",
        choice: { label: "Stop", destructive: true },
        // Confirmed after it ended: nothing to stop. Perry refuses to cancel a finished task too.
        onChoose: () => !stoppable(latest.current) ? setSaid({ tone: "quiet", text: "It already finished, so there was nothing to stop." }) : perform(thread.kind === "task"
          ? { label: "Stop", run: () => cancelTask({ key: serverKey, taskId: raw }) }
          : { label: "Stop", run: () => stopChat({ key: serverKey, id: thread.chatId! }) }),
      }),
    });
  }
  const chat = thread.chatId ?? thread.sourceChatId;
  return (
    <View className="gap-3">
      {acts.length ? (
        <View className="flex-row flex-wrap gap-2">
          {acts.map((act) => (
            <Action key={act.label} label={busy === act.label && act.label === "Stop" ? "Stopping…" : act.label} accessibilityLabel={act.label}
              tone={act.tone === "secondary" || !act.tone ? "outline" : act.tone} disabled={busy !== null || offline} loading={busy === act.label}
              onPress={() => act.label === "Stop" || act.label === "Answer" ? void act.run() : perform(act)} />
          ))}
        </View>
      ) : null}
      {sending ? <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">Sending…</Text> : null}
      {said ? <Text accessibilityRole={said.tone === "error" ? "alert" : undefined} accessibilityLiveRegion="polite" className={`text-sm ${said.tone === "error" ? "text-danger-foreground" : "text-foreground-muted"}`}>{said.text}</Text> : null}
      {chat ? <OpenChat id={chat} /> : null}
      {sheet}
    </View>
  );
}

/** The chat it runs in, as a row of T3's grouped list. */
function OpenChat({ id }: { id: string }) {
  return (
    <ListSection>
      <RowPressable accessibilityRole="link" accessibilityLabel="Open the chat" onPress={() => router.push({ pathname: "/chat/[id]", params: { id, from: "work" } })} className="bg-grouped-card">
        <ListRowLayout icon="bubble.left" label="Open the chat"
          accessory={<SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-subtle" type="monochrome" weight="semibold" />} />
      </RowPressable>
    </ListSection>
  );
}

/** A run's steps. How it stands is said once, under the title. */
function RunItem({ item, serverKey }: { item: Extract<FeedItem, { kind: "run" }>; serverKey: string }) {
  const status = item.status === "done" ? "ok" : item.status === "failed" ? "error" : "running";
  return (
    <View className="gap-1">
      <RunSteps serverKey={serverKey} work={{ runId: item.runId, status, startedAt: item.at, ...(item.endedAt !== undefined ? { finishedAt: item.endedAt } : {}), stepCount: 0 }} />
    </View>
  );
}

function FeedLine({ item }: { item: Exclude<FeedItem, { kind: "run" }> }) {
  if (item.kind === "said") return <Labelled label="You added">{item.text}</Labelled>;
  if (item.kind === "update") return <Labelled label="Perry">{item.text}</Labelled>;
  if (item.kind === "approval" || item.kind === "question") return <Labelled label="Waited for you">{item.text}</Labelled>;
  if (item.kind === "error") return <Labelled label={item.step ? `Stopped at: ${item.step}` : "What went wrong"} danger><Clamp text={item.text} /></Labelled>;
  return <Labelled label={item.reply ? "Reply" : "Result"}><Clamp text={item.text} /></Labelled>;
}

function Labelled({ label, danger, children }: { label: string; danger?: boolean; children: ReactNode }) {
  return (
    <View className="gap-0.5">
      <Text className={`text-xs ${danger ? "text-danger-foreground" : "text-foreground-muted"}`}>{label}</Text>
      {typeof children === "string" ? <Text selectable className="text-sm text-foreground">{children}</Text> : children}
    </View>
  );
}

function Section({ title, docked, children }: { title: string; docked?: boolean; children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text accessibilityRole="header" textRole="footnote" className="px-2 font-t3-medium text-foreground-muted android:px-4">{title}</Text>
      {/* A box to write in is T3's composer surface; the rest, T3's grouped surface. */}
      <View className={docked ? "gap-3 border border-composer-border bg-composer-surface p-3" : "gap-3 border-continuous bg-grouped-card p-4"} style={{ borderRadius: docked ? 26 : MOBILE_SHAPE.group.ios }}>{children}</View>
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View className="min-h-[52px] min-w-0 flex-row items-center gap-3 px-4 py-3.5">
      <Text className="text-base text-foreground-muted">{label}</Text>
      {/* One line, cut short with an ellipsis: never a model's name broken at its hyphen. */}
      <Text selectable numberOfLines={1} ellipsizeMode="tail" className="min-w-0 flex-1 text-right text-base text-foreground">{value}</Text>
    </View>
  );
}

/** Long text, a few lines with the rest a tap away. */
function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 320 || text.split("\n").length > 6;
  return (
    <View className="gap-1">
      <Text selectable numberOfLines={open || !long ? undefined : 6} className="text-sm text-foreground">{text}</Text>
      {long ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} hitSlop={6} className="min-h-8 justify-center self-start active:opacity-60">
          <Text className="text-sm text-foreground-muted">{open ? "Show less" : "Show all"}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

type NoteSend = { kind: "steer"; id: Id<"tasks">; text: string; requestId: string }
  | { kind: "chat"; id: Id<"conversations">; text: string; requestId: string }
  | { kind: "changes"; id: Id<"tasks">; text: string; version: string };

/**
 * A box under the work: a note to a running task or reply, or what to change in a result, up to `max` characters.
 * The same words resent keep their request id. `onSent` hears the words said once it went, for a box that goes then.
 */
function Note({ label, placeholder, sent, max, onSent, send }: { label: string; placeholder: string; sent: string; max: number; onSent?: (said: string) => void; send: (text: string, requestId: string) => NoteSend }) {
  const { session, connection } = usePerry();
  const key = session!.server.key;
  const steer = useMutation(api.tasks.steerFromDashboard);
  const sendChat = useMutation(api.dashboard.sendChat);
  const resolve = useMutation(api.tasks.resolveCompletionFromDashboard);
  const [text, setText] = useState("");
  useUnsent(text);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: "quiet" | "error"; text: string } | null>(null);
  // `tried`: the result version an earlier send of these words went with.
  const request = useRef<{ text: string; id: string; tried?: string } | null>(null);
  const offline = connection.status !== "online";
  const submit = async () => {
    const value = text.trim();
    if (!value || busy || offline) return;
    // Kept after an answer that was lost on the way, so a retry is the same request; edited words are a new one.
    if (request.current?.text !== value) request.current = { text: value, id: newRequestId() };
    const held = request.current;
    const call = send(value, held.id);
    const earlier = held.tried;
    if (call.kind === "changes") held.tried = call.version;
    setBusy(true);
    setSaid(null);
    try {
      if (call.kind === "steer") await steer({ key, id: call.id, text: call.text, requestId: call.requestId });
      else if (call.kind === "chat") await sendChat({ key, id: call.id, text: call.text, requestId: call.requestId });
      else await resolve({ key, id: call.id, version: call.version, action: "continue", changes: call.text });
      request.current = null;
      setText("");
      setSaid({ tone: "quiet", text: sent });
      onSent?.(sent);
    } catch (cause) {
      // The same words sent before for this result, and the result has moved on: that earlier send got through.
      if (call.kind === "changes" && earlier === call.version && /saved result changed/i.test(errorText(cause))) {
        request.current = null;
        setText("");
        setSaid({ tone: "quiet", text: sent });
        onSent?.(sent);
      } else setSaid({ tone: "error", text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  };
  const theme = useUniwindTheme();
  return (
    <Section title={label} docked>
      <TextInput accessibilityLabel={label} value={text} onChangeText={setText} placeholder={placeholder} placeholderTextColor={theme["--color-placeholder"]}
        multiline maxLength={max} editable={!busy && !offline}
        className={`min-h-[48px] px-1.5 py-1 font-sans text-base text-foreground ${busy || offline ? "opacity-50" : ""}`} />
      <View className="flex-row items-center gap-3">
        {/* How much is left, once it starts to matter. */}
        {text.length > max * 0.8 ? <Text accessibilityLiveRegion="polite" className="pl-1.5 text-xs tabular-nums text-foreground-muted">{`${text.length} / ${max}`}</Text> : null}
        <View className="ml-auto"><Action label={busy ? "Sending…" : "Send"} accessibilityLabel={`Send: ${label}`} tone="primary" disabled={!text.trim() || busy || offline} loading={busy} onPress={() => void submit()} /></View>
      </View>
      {said ? <Text accessibilityRole={said.tone === "error" ? "alert" : undefined} accessibilityLiveRegion="polite" className={`text-sm ${said.tone === "error" ? "text-danger-foreground" : "text-foreground-muted"}`}>{said.text}</Text> : null}
    </Section>
  );
}
