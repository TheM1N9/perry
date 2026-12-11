/**
 * The Board: what needs you, what Perry is working on, what is up next, what was done today and what failed, in the
 * desktop Board's lanes (src/board/lanes.ts). Approvals are answered on it; a chat's question opens its chat; a
 * task's question and a change to Brain open as a sheet (ask/[id].tsx); other work opens its page (work/[id].tsx).
 *
 * It paints at once from the Board kept on the phone, with a thin line while it updates, and offline shows that copy
 * read only. Its reads run only while the tab is in focus, so the tab stays small while another one is open.
 * A notification or link opens it with the item named in the address (src/push/payload.ts). What an answer led to
 * is one line that goes by itself. Lanes and rows fade in where they land, and what goes collapses in place
 * (~/board/motion.tsx), so nothing ever draws over anything else.
 */
import { router, Stack, useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { functionName } from "@/client/backend";
import { useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { PendingApproval } from "@/convex/approvals";
import { Action } from "~/board/button";
import { readCachedBoard, writeCachedBoard } from "~/board/cache";
import { lanesOf, startOfToday, type Lanes, type Need } from "~/board/lanes";
import { Collapse, FADE_IN, ProgressLine, useSteady } from "~/board/motion";
import { usePauseControl } from "~/board/pause";
import { ApprovalRow, Lane, MissedRow, NeedRow, Slot, WorkRow } from "~/board/rows";
import { describeSettled, type Outcome } from "~/needs-you/decide";
import { serverNow } from "~/perry/clock";
import { usePrefetch } from "~/perry/prefetch";
import { usePerry } from "~/perry/provider";
import { PushCard } from "~/push/cards";
import { usePush } from "~/push/push";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { ConnectionBanner } from "~/ui";
import { BehindBar, tabTitle, UnderBar, useAwayTitle } from "~/ui/header";
import { useKeepTop } from "~/ui/keep-top";

export { ScreenError as ErrorBoundary } from "~/ui";

/** The kept copy is written this long after the Board last changed, not on every step of a running reply. */
const KEEP_AFTER_MS = 3000;
/** An answered approval's one line stays this long before its row goes. */
const SETTLED_MS = 1600;
/** If its row was not on screen to collapse, it is let go this long after that. */
const SETTLED_LATEST_MS = SETTLED_MS + 1000;
/** The space between the Board's blocks (the column's gap-5), closed with whatever collapses above it. */
const GAP = 20;
/** A quiet outcome's line goes by itself after this long. */
const OUTCOME_MS = 4000;

type Focus = { approval?: string; question?: string; chat?: string; answering?: string };

/** Board pages asked ahead, at most. */
const AHEAD = 4;
const THREAD = functionName(api.board.thread);

export default function Board() {
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const focused = useIsFocused();
  const { outcome, say } = usePush();
  const focus = useLocalSearchParams<Focus>();
  const args = focused ? { key } : "skip";
  const board = useOptionalQuery(api.board.get, args);
  const approvals = useOptionalQuery(api.approvals.pending, args);
  const pause = useOptionalQuery(api.pause.status, args);
  // The last pause state read stays while a sheet covers the Board, so Pause doesn't look disabled behind it.
  const [pauseSeen, setPauseSeen] = useState(pause.value);
  if (pause.value && pause.value !== pauseSeen) setPauseSeen(pause.value);
  const offline = connection.status !== "online";

  // Today, moved on at midnight, so Done today lets go of yesterday on a Board left open.
  const [today, setToday] = useState(() => startOfToday(serverNow()));
  useEffect(() => {
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const timer = setTimeout(() => setToday(startOfToday(serverNow())), Math.max(1000, tomorrow.getTime() - serverNow() + 1000));
    return () => clearTimeout(timer);
  }, [today]);
  const fresh = useMemo(() => board.value && approvals.value ? lanesOf(board.value, approvals.value, pause.value, Math.max(serverNow(), today)) : null, [board.value, approvals.value, pause.value, today]);
  // The lanes now, and the last ones seen this launch; then the kept copy from an earlier one.
  const [live, last] = useStable(fresh);
  const [kept, setKept] = useState<Lanes | null>(null);
  useEffect(() => {
    let current = true;
    void readCachedBoard(serverId).then((saved) => { if (current) setKept(saved); });
    return () => { current = false; };
  }, [serverId]);
  const keptKey = live ? JSON.stringify(live) : null;
  useEffect(() => {
    if (!keptKey) return;
    const timer = setTimeout(() => writeCachedBoard(serverId, JSON.parse(keptKey) as Lanes), KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [serverId, keptKey]);
  const lanes = live ?? last ?? kept;
  // The pages the owner is likely to open, asked ahead so they open at once: what needs them first, then the work
  // going on, then what is done.
  const ahead = useMemo(() => !live ? [] : [
    ...live.needs.flatMap((need) => need.kind === "review" ? [need.work.id] : need.kind === "task-question" ? [`task:${need.taskId}`] : []),
    ...live.working.map((work) => work.id),
    ...live.done.map((work) => work.id),
  ].slice(0, AHEAD).map((id) => ({ name: THREAD, args: { key, id } })), [live, key]);
  usePrefetch(ahead, focused && !offline);
  // Read only offline, or while the lanes shown are not live yet. Out of focus (a sheet over it) its reads pause, but
  // what it shows is still the last live Board, so its buttons stay as they were rather than dimming behind the sheet.
  const readOnly = offline || (!live && (focused || !last));
  const updating = focused && !live && !offline;
  const checking = useSteady(updating && !lanes);

  // Answered here: gone at once, before Perry's list says so. Only ids still listed are kept.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setGone((before) => before.size ? new Set([...before].filter((id) => approvals.value?.some((approval) => approval.id === id))) : before);
  }, [approvals.value]);
  const hide = useCallback((id: string) => setGone((before) => new Set(before).add(id)), []);
  // Answered and saying so in a line, until its row has gone: kept here, since Perry's list drops it at once.
  // `leaving`: the line has been read and its row is collapsing (motion.tsx); once collapsed, `finish` lets it go.
  const [settling, setSettling] = useState<ReadonlyMap<string, Settling>>(new Map());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>[]>());
  useEffect(() => {
    const pending = timers.current;
    return () => { for (const list of pending.values()) list.forEach(clearTimeout); pending.clear(); };
  }, []);
  const finish = useCallback((id: string) => {
    timers.current.get(id)?.forEach(clearTimeout);
    timers.current.delete(id);
    hide(id);
    setSettling((before) => { if (!before.has(id)) return before; const after = new Map(before); after.delete(id); return after; });
  }, [hide]);
  // Held from the moment an answer leaves: Perry's list can drop it before the answer comes back.
  const holdAnswering = useCallback((approval: PendingApproval) => {
    setSettling((before) => before.has(approval.id) ? before : new Map(before).set(approval.id, { approval, text: null, leaving: false }));
  }, []);
  // Not through: let go, so the row shows as Perry's list has it, with its warning, to answer again.
  const letGo = useCallback((approval: PendingApproval) => {
    setSettling((before) => { if (before.get(approval.id)?.text !== null) return before; const after = new Map(before); after.delete(approval.id); return after; });
  }, []);
  const settle = useCallback((approval: PendingApproval, result: Outcome) => {
    setSettling((before) => new Map(before).set(approval.id, { approval, text: result.text, leaving: false }));
    timers.current.get(approval.id)?.forEach(clearTimeout);
    timers.current.set(approval.id, [
      setTimeout(() => setSettling((before) => {
        const entry = before.get(approval.id);
        return entry ? new Map(before).set(approval.id, { ...entry, leaving: true }) : before;
      }), SETTLED_MS),
      setTimeout(() => finish(approval.id), SETTLED_LATEST_MS),
    ]);
  }, [finish]);

  // What a notification or link opened: a task's question or a change to Brain in its sheet, an approval above the lanes.
  const opened = useOpened(focus, key, focused);
  const answeredHere = focus.approval !== undefined && (settling.has(focus.approval) || gone.has(focus.approval));
  const shownApproval = (focus.approval ? settling.get(focus.approval)?.approval : undefined)
    ?? (opened.approval && !gone.has(opened.approval.id) ? opened.approval : null);
  const settledText = focus.approval && !answeredHere && opened.approval === null && opened.recent && outcome?.about !== focus.approval ? describeSettled(opened.recent.find((row) => row.id === focus.approval)) : null;
  // The Board's own address, even when a line goes by itself while another screen is over it.
  const navigation = useNavigation();
  const close = () => { say(null); navigation.setParams({ approval: undefined, question: undefined, chat: undefined, answering: undefined } as never); };

  const control = usePauseControl({ serverKey: key, view: pause.value ?? pauseSeen, disabled: readOnly, onError: (text) => say({ tone: "warning", text }) });
  const needs = useMemo(() => mergeNeeds(lanes?.needs ?? [], settling, gone, shownApproval?.id), [lanes, settling, gone, shownApproval?.id]);
  // Counted at once: an answered approval saying what became of it is no longer waiting on you.
  const waiting = needs.filter((need) => need.kind !== "approval" || !settling.get(need.approval.id)?.text).length;
  // Nothing left in Needs you but lines on their way out: the lane goes as one.
  const needsLeaving = needs.length > 0 && needs.every((need) => need.kind === "approval" && settling.get(need.approval.id)?.leaving);
  const finishNeeds = () => { for (const need of needs) if (need.kind === "approval") finish(need.approval.id); };
  const openedSettling = shownApproval ? settling.get(shownApproval.id) : undefined;
  const empty = lanes !== null && !shownApproval && !needs.length && !lanes.working.length && !lanes.next.length && !lanes.done.length && !lanes.failed.length;

  const away = useAwayTitle();
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const { props: keepTop } = useKeepTop((y) => list.current?.scrollTo({ y, animated: false }));

  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{
        // While Perry is paused or out of reach the title says so, in place of "Board".
        ...tabTitle("Board", away ?? (control.paused ? { title: "Perry is paused", tone: "warning", testID: "board-paused" } : undefined)),
        headerRight: () => control.button,
      }} />
      <ScrollView ref={list} {...keepTop} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        contentContainerClassName="w-full max-w-[640px] self-center gap-5 px-4 pb-10 pt-2">
        {/* Lanes there at first paint just show; ones that come later fade in where they land; going, they collapse. */}
        <LayoutAnimationConfig skipEntering>
          <ConnectionBanner />
          <PushCard />
          {outcome ? <OutcomeLine key={outcome.text} outcome={outcome} onDone={outcome.about && outcome.about === focus.approval ? close : () => say(null)} /> : null}
          {settledText ? <OutcomeLine key={settledText} outcome={{ tone: "quiet", text: settledText }} onDone={close} /> : null}
          {shownApproval ? (
            <Collapse key={shownApproval.id} leaving={Boolean(openedSettling?.leaving)} gap={GAP} onGone={() => finish(shownApproval.id)}>
              <Animated.View entering={FADE_IN} className="gap-2">
                <Lane id="opened" title="Opened" count={openedSettling?.text ? 0 : 1}>
                  <ApprovalRow approval={shownApproval} offline={readOnly} disconnected={offline} focused settled={openedSettling?.text ?? undefined}
                    onAnswering={holdAnswering} onSettled={settle} onFailed={letGo} />
                </Lane>
                {openedSettling ? null : <Action fullWidth label="Close" onPress={close} />}
              </Animated.View>
            </Collapse>
          ) : null}
          {!lanes ? checking ? <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-foreground-muted">Checking what Perry is doing…</Text> : null
            : empty ? <Animated.View entering={FADE_IN} className="py-16"><EmptyState variant="plain" title="Nothing needs you" detail="Perry isn't working on anything right now." /></Animated.View> : (
              <>
                {needs.length ? (
                  <Collapse leaving={needsLeaving} gap={GAP} onGone={finishNeeds}>
                    <Lane id="needs" title="Needs you" count={waiting}>
                      {needs.map((need, index) => need.kind === "approval" ? (
                        <Collapse key={need.id} leaving={Boolean(settling.get(need.approval.id)?.leaving)} onGone={() => finish(need.approval.id)}>
                          <Slot first={index === 0}>
                            <ApprovalRow approval={need.approval} offline={readOnly} disconnected={offline} settled={settling.get(need.approval.id)?.text ?? undefined}
                              onAnswering={holdAnswering} onSettled={settle} onFailed={letGo} />
                          </Slot>
                        </Collapse>
                      ) : <Slot key={need.id} first={index === 0}><NeedRow need={need} offline={offline} /></Slot>)}
                    </Lane>
                  </Collapse>
                ) : null}
                {lanes.working.length ? (
                  <Lane id="working" title="Working" count={lanes.working.length}>
                    {lanes.working.map((work, index) => <Slot key={work.id} first={index === 0}><WorkRow work={work} lane="working" offline={offline} /></Slot>)}
                  </Lane>
                ) : null}
                {lanes.next.length ? (
                  <Lane id="next" title="Up next" count={lanes.next.length}>
                    {lanes.next.map((item, index) => (
                      <Slot key={item.id} first={index === 0}>
                        {item.kind === "missed" ? <MissedRow missed={item.missed} offline={readOnly} /> : <WorkRow work={item.work} lane="next" offline={offline} />}
                      </Slot>
                    ))}
                  </Lane>
                ) : null}
                {lanes.done.length ? (
                  <Lane id="done" title="Done today" count={lanes.done.length}>
                    {lanes.done.map((work, index) => <Slot key={work.id} first={index === 0}><WorkRow work={work} lane="done" offline={offline} /></Slot>)}
                  </Lane>
                ) : null}
                {lanes.failed.length ? (
                  <Lane id="failed" title="Failed" count={lanes.failed.length}>
                    {lanes.failed.map((work, index) => <Slot key={work.id} first={index === 0}><WorkRow work={work} lane="failed" offline={offline} /></Slot>)}
                  </Lane>
                ) : null}
              </>
            )}
        </LayoutAnimationConfig>
      </ScrollView>
      <BehindBar />
      <UnderBar><ProgressLine active={updating} /></UnderBar>
      {control.sheet}
    </View>
  );
}

/** `text` null: the answer is on its way. */
type Settling = { approval: PendingApproval; text: string | null; leaving: boolean };

/**
 * What an answer led to, in one line under the header. A quiet one goes by itself after a few seconds; one on its
 * way stays until what follows replaces it; a warning stays until OK. Going, it collapses (motion.tsx).
 */
function OutcomeLine({ outcome, onDone }: { outcome: Outcome; onDone: () => void }) {
  const leaves = outcome.tone === "quiet" && !outcome.pending;
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaves) return;
    const timer = setTimeout(() => setLeaving(true), OUTCOME_MS);
    return () => clearTimeout(timer);
  }, [leaves]);
  return (
    <Collapse leaving={leaving} gap={GAP} onGone={onDone}>
    <Animated.View entering={FADE_IN} accessibilityLiveRegion="polite"
      className="min-h-9 flex-row items-center gap-3 px-2">
      <Text accessibilityRole={outcome.tone === "warning" ? "alert" : undefined} numberOfLines={3}
        className={`min-w-0 flex-1 text-sm ${outcome.tone === "warning" ? "text-warning-foreground" : "text-foreground-secondary"}`}>{outcome.text}</Text>
      {leaves ? null : (
        <Pressable accessibilityRole="button" accessibilityLabel={outcome.tone === "warning" ? "OK" : "Close"} onPress={() => setLeaving(true)} hitSlop={10} className="min-h-9 justify-center active:opacity-60">
          <Text className="font-t3-medium text-sm text-primary-text">{outcome.tone === "warning" ? "OK" : "Close"}</Text>
        </Pressable>
      )}
    </Animated.View>
    </Collapse>
  );
}

/**
 * Needs you as shown: Perry's list, less what was answered here, with the approvals still saying what became of them
 * kept in their place (approvals come first, oldest first, as lanes.ts lists them).
 */
function mergeNeeds(listed: Need[], settling: ReadonlyMap<string, { approval: PendingApproval }>, gone: ReadonlySet<string>, opened: string | undefined): Need[] {
  const approvals = listed.filter((need): need is Extract<Need, { kind: "approval" }> => need.kind === "approval");
  const present = new Set(approvals.map((need) => need.approval.id));
  const held = [...settling.values()].filter(({ approval }) => !present.has(approval.id)).map(({ approval }) => ({ kind: "approval" as const, id: `approval:${approval.id}`, approval }));
  const shown = [...approvals, ...held].filter((need) => !gone.has(need.approval.id) && need.approval.id !== opened).sort((a, b) => a.approval.createdAt - b.approval.createdAt);
  return [...shown, ...listed.filter((need) => need.kind !== "approval")];
}

/**
 * Rows keep the same objects while what they show is unchanged, so a running reply's next step re-renders its own
 * row only. Each update is compared with the last lanes (held in state, so only what is on the Board now is kept);
 * those last lanes also stand in while the reads are paused or failing.
 */
function useStable(lanes: Lanes | null): [live: Lanes | null, last: Lanes | null] {
  const [held, setHeld] = useState<{ from: Lanes | null; stable: Lanes | null }>({ from: null, stable: null });
  if (!lanes) return [null, held.stable];
  if (lanes === held.from) return [held.stable, held.stable];
  const before = new Map<string, { json: string; value: unknown }>();
  if (held.stable) {
    for (const item of [...held.stable.needs, ...held.stable.working, ...held.stable.next, ...held.stable.done, ...held.stable.failed]) {
      before.set(item.id, { json: JSON.stringify(item), value: item });
    }
  }
  const keep = <T extends { id: string }>(item: T): T => {
    const seen = before.get(item.id);
    return seen && seen.json === JSON.stringify(item) ? seen.value as T : item;
  };
  const stable: Lanes = { needs: lanes.needs.map(keep), working: lanes.working.map(keep), next: lanes.next.map(keep), done: lanes.done.map(keep), failed: lanes.failed.map(keep) };
  // Derived from the last render's lanes, as React's "storing information from previous renders" does.
  setHeld({ from: lanes, stable });
  return [stable, stable];
}

/**
 * The item a notification or link named. A task's question, and a change to Brain or an approval with no chat, open in
 * their sheet (once each, then the address forgets them); an approval in a chat is shown above the lanes, or what
 * became of it. Approve or Deny pressed on a notification (`answering`) only shows it: the answer is on its way.
 */
function useOpened(focus: Focus, key: string, focused: boolean) {
  const approval = useQuery(api.approvals.active, focus.approval ? { key, id: focus.approval } : "skip");
  const recent = useQuery(api.approvals.recent, focus.approval && approval === null ? { key } : "skip");
  const done = useRef<string | null>(null);
  useEffect(() => {
    // Once the address no longer names it, the same link opens it again.
    if (!focus.question && !focus.approval) done.current = null;
    if (!focused) return;
    if (focus.question && !focus.chat && done.current !== `question:${focus.question}`) {
      done.current = `question:${focus.question}`;
      router.setParams({ question: undefined });
      router.push({ pathname: "/ask/[id]", params: { id: `question:${focus.question}` } });
    } else if (focus.question && focus.chat) {
      // An older link to a chat's question: the chat docks it.
      router.setParams({ question: undefined, chat: undefined });
      router.push({ pathname: "/chat/[id]", params: { id: focus.chat, from: "board", question: focus.question } });
    } else if (approval && (approval.proposal || !approval.chat) && !focus.answering && done.current !== `approval:${approval.id}`) {
      done.current = `approval:${approval.id}`;
      router.setParams({ approval: undefined });
      router.push({ pathname: "/ask/[id]", params: { id: `approval:${approval.id}` } });
    }
  }, [focused, focus.question, focus.approval, focus.chat, focus.answering, approval]);
  return { approval: approval && (approval.chat && !approval.proposal || focus.answering) ? approval : approval === null ? null : undefined, recent };
}
