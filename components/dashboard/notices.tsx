"use client";

import Link from "next/link";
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
  const respond = useMutation(api.notices.respond);
  const offer = useOptionalQuery(api.approvals.suggestion, { key: dashboardKey }, { missingOk: true }).value;
  const answer = useMutation(api.approvals.answerSuggestion);
  const dismiss = useMutation(api.notices.dismiss);
  const setDone = useMutation(api.todos.setDone);
  const pushBack = useMutation(api.todos.pushBack);
  if (!found?.length && !offer) return null;
  return (
    <div className={className}>
      {offer && (
        <Alert key={offer.id} role="region" aria-label="Approval suggestion" className="[overflow-wrap:anywhere]">
          <AlertTitle>Always allow this here?</AlertTitle>
          <AlertDescription>
            You’ve approved <code>{offer.action}</code> {offer.approvals} times on {offer.runner}.
            <div className="mt-1 font-mono text-xs">{offer.where}</div>
          </AlertDescription>
          <AlertAction>
            <ActionButton size="sm" variant="ghost" action={() => answer({ key: dashboardKey, id: offer.id, allow: false })}>No, keep asking</ActionButton>
            <ActionButton size="sm" action={() => answer({ key: dashboardKey, id: offer.id, allow: true })}
              success="Rule saved. Revoke it in Settings → Approval rules.">Always allow</ActionButton>
          </AlertAction>
        </Alert>
      )}
      {found?.map((notice) => (
        <Alert key={notice.id} variant="quiet" role="region" aria-label={notice.choice ? "Your rhythm" : NOTICE_HEADING[notice.kind]} data-notice={notice.kind}>
          <AlertTitle>{notice.choice ? "Your rhythm" : NOTICE_HEADING[notice.kind]}</AlertTitle>
          <AlertDescription className="whitespace-pre-line">{notice.text}</AlertDescription>
          <AlertAction>
            {notice.choice && <ActionButton size="sm" action={() => respond({ key: dashboardKey, id: notice.id, choice: true })}>{notice.choice}</ActionButton>}
            {notice.actions.map((action) => action.kind === "open"
              ? <Button key={action.label} size="sm" nativeButton={false} render={<Link href={noticePath(action)} onClick={() => void respond({ key: dashboardKey, id: notice.id }).catch(() => {})} />}>{action.label}</Button>
              : <ActionButton key={action.label} size="sm" variant="outline"
                action={() => action.kind === "done" ? setDone({ key: dashboardKey, id: action.todoId, done: true }) : pushBack({ key: dashboardKey, id: action.todoId, minutes: action.minutes })}>{action.label}</ActionButton>)}
            <Button size="sm" variant="ghost" onClick={() => void dismiss({ key: dashboardKey, id: notice.id }).catch(() => {})}>{notice.choice === "Use quiet hours" ? "No thanks" : "Dismiss"}</Button>
          </AlertAction>
        </Alert>
      ))}
    </div>
  );
}
