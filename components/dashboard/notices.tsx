"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { boardLink } from "@/lib/board-links";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NOTICE_HEADING, noticePath } from "@/lib/notice-actions";
import { useSession } from "@/lib/session";
import { ActionButton } from "./common";

/**
 * What Perry raised on his own (convex/notify.ts, notice) and is still open: a heads-up, the brief, good news, a failing
 * schedule. Each carries the one next step it has as a button, and goes when the owner puts it away or its time passes.
 * One read of at most a handful of small rows, live; nothing is kept here.
 */
export function Notices({ className }: { className?: string }) {
  const { dashboardKey } = useSession();
  const found = useOptionalQuery(api.notices.open, { key: dashboardKey }, { missingOk: true }).value;
  const router = useRouter();
  const accept = useMutation(api.routines.accept);
  const dismiss = useMutation(api.notices.dismiss);
  const setDone = useMutation(api.todos.setDone);
  const pushBack = useMutation(api.todos.pushBack);
  if (!found?.length) return null;
  return (
    <div className={className}>
      {found.map((notice) => (
        <Alert key={notice.id} variant="quiet" role="region" aria-label={NOTICE_HEADING[notice.kind]} data-notice={notice.kind}>
          <AlertTitle>{notice.offer ? notice.offer.kind === "job" ? "Suggested routine" : "Personal skill" : NOTICE_HEADING[notice.kind]}</AlertTitle>
          <AlertDescription className="whitespace-pre-line [overflow-wrap:anywhere]">{notice.text}</AlertDescription>
          <AlertAction>
            {notice.offer && (
              <ActionButton size="sm"
                confirm={notice.offer.kind === "skill" ? {
                  title: `Save $${notice.offer.name}?`, label: "Save skill", variant: "default",
                  body: <span className="block max-h-[50vh] overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{[`Inputs · ${notice.offer.inputs}`, "", ...notice.offer.steps.map((step, i) => `${i + 1}. ${step}`)].join("\n")}</span>,
                } : undefined}
                action={async () => {
                  const id = await accept({ key: dashboardKey, id: notice.id });
                  router.push(notice.offer?.kind === "job" ? boardLink({ channel: "jobs", thread: `job:${id}` }) : `/apps/skills?skill=${id}`);
                }}>{notice.offer.kind === "job" ? "Yes" : "Review skill"}</ActionButton>
            )}
            {notice.actions.map((action) => action.kind === "open"
              ? <Button key={action.label} size="sm" nativeButton={false} render={<Link href={noticePath(action)} />}>{action.label}</Button>
              : <ActionButton key={action.label} size="sm" variant="outline"
                action={() => action.kind === "done" ? setDone({ key: dashboardKey, id: action.todoId, done: true }) : pushBack({ key: dashboardKey, id: action.todoId, minutes: action.minutes })}>{action.label}</ActionButton>)}
            <ActionButton size="sm" variant="ghost" action={() => dismiss({ key: dashboardKey, id: notice.id })}>{notice.offer ? "No" : "Dismiss"}</ActionButton>
          </AlertAction>
        </Alert>
      ))}
    </div>
  );
}
