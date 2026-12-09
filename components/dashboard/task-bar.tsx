"use client";

import { useState } from "react";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { firstSentence, longAge, questionOf, STATUS_LABEL } from "./screens/board-lib";
import { tickText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { MoreMenu, useThreadActions } from "./screens/board-actions";
import { AnswerButton, boxKey, LaterButtons, useAnswers, useCarryOut, WriteBox, type Answer } from "./screens/board-answers";
import { StatusRing } from "./screens/board-status";
import { TaskSteering } from "./task-steering";
import { useRemoving } from "./undo-remove";
import type { ThreadView } from "@/convex/board";

/*
 * A task's card on the Board opens its chat, so what the card asks is answered here too: its question, its result to
 * accept, a failure to retry, a word while it works, or cancelling it while it waits. Nothing shows once there is nothing to do with it.
 * What the chat asks by itself (an approval, an agent's own question) the chat already shows.
 */
export function TaskBar({ taskId }: { taskId: string }) {
  const { dashboardKey } = useSession();
  // The chat stays readable when this one read fails.
  const { value: view } = useOptionalQuery(api.board.thread, { key: dashboardKey, id: `task:${taskId}` });
  const removing = useRemoving().has(`task:${taskId}`);
  return view?.task && !removing ? <Bar view={view} /> : null;
}

function Bar({ view }: { view: ThreadView }) {
  const { thread, task } = view;
  const { answersOf, boxOf, later } = useAnswers();
  const carryOut = useCarryOut();
  const actions = useThreadActions(thread, task);
  const [writing, setWriting] = useState("");
  const [busy, setBusy] = useState("");
  const waiting = questionOf(view);
  const putOff = later(waiting);
  const answers = answersOf(thread, waiting, "").filter((answer) => answer.kind !== "go" && !(putOff && answer.id === "drop"));
  const box = boxOf(thread, answers);
  const steering = task?.status === "running" && thread.canSteer;
  const more = actions.more.filter((action) => action.label !== "Open chat");
  if (!answers.length && !steering && !more.length) return null;
  const press = async (answer: Answer) => {
    if (answer.kind === "write") return setWriting(boxKey(answer));
    if (answer.kind === "go" || answer.kind === "look" || busy) return;
    setBusy(answer.id);
    await carryOut(thread.id, answer);
    setBusy("");
  };
  const line = waiting ? waiting.need.garbled ? "Perry's question came through garbled. Say what you want in your own words, or drop it." : waiting.need.question
    : thread.fix ? firstSentence(thread.fix.reason) : thread.status === "blocked" || thread.status === "failed" ? thread.now : undefined;
  const raw = waiting?.need.garbled ? waiting.text : waiting?.need.details;
  return <section aria-label="This task" className="mb-2 rounded-2xl border border-border/50 bg-muted/30 px-4 py-3 text-sm" data-task-bar={thread.status}>
    {steering && !answers.length ? <div className="flex items-center gap-1.5"><div className="min-w-0 flex-1"><TaskSteering task={task} compact /></div><MoreMenu actions={more} /></div> : <>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <StatusRing status={waiting && thread.label !== "Snoozed" ? "waiting" : thread.status} className="size-3.25" />
        <span className="min-w-0 flex-1">{waiting && thread.label !== "Snoozed" ? <>Waiting for you for <span ref={tickText((now) => longAge(now - waiting.at))} /></> : thread.label || STATUS_LABEL[thread.status]}</span>
        <MoreMenu actions={more} />
      </div>
      {line && <p className="mt-0.5 max-h-40 overflow-y-auto text-[0.9375rem] leading-6 [overflow-wrap:anywhere]" data-need-question>{line}</p>}
      {raw && <details className="mt-1 text-xs text-muted-foreground"><summary className="w-fit cursor-pointer rounded-sm outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3">{waiting?.need.garbled ? "Show what Perry wrote" : "Show details"}</summary><p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{raw}</p></details>}
      {box && writing === boxKey(box) ? <WriteBox key={writing} id={thread.id} answer={box} autoFocus className="mt-2" onSent={() => setWriting("")} onCancel={() => setWriting("")} />
        : answers.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {answers.map((answer) => <AnswerButton key={answer.id} size="sm" answer={answer} busy={busy === answer.id} disabled={Boolean(busy)} onPress={() => void press(answer)} />)}
          {box?.id === "retry-with" && <AnswerButton size="sm" answer={box} quiet onPress={() => setWriting(boxKey(box))} />}
          <LaterButtons later={putOff} onPick={(answer) => void press(answer)} />
        </div>}
    </>}
    {actions.dialogs}
  </section>;
}
