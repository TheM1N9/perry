"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Fix } from "@/convex/health";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { ActionButton } from "./common";

/**
 * What is wrong with Perry's setup, with the one thing that fixes it beside it (convex/health.ts): an engine signed out
 * or too old, the computer not answering, a connection that expired. Shows the first, where the chat is, and nothing
 * while all is well. Signing in goes on at Settings → Engines, where the page or code the engine gives is shown.
 */
export function HealthNotice({ className }: { className?: string }) {
  const { dashboardKey } = useSession();
  const router = useRouter();
  // Beside the chat, never in its way: a Perry from before this has no such function, and then nothing shows.
  const issues = useOptionalQuery(api.health.issues, { key: dashboardKey }, { missingOk: true }).value;
  const requestAuth = useMutation(api.engines.requestAuth);
  const requestUpdate = useMutation(api.engineUpdates.request);
  const requestInstall = useMutation(api.engineUpdates.install);
  const issue = issues?.[0];
  if (!issue) return null;
  const run = async (fix: Exclude<Fix, { kind: "open" }>) => {
    if (fix.kind === "update") await requestUpdate({ key: dashboardKey, runnerId: fix.runnerId, engine: fix.engine });
    else if (fix.kind === "install") await requestInstall({ key: dashboardKey, runnerId: fix.runnerId, engine: fix.engine });
    else { await requestAuth({ key: dashboardKey, runnerId: fix.runnerId, engine: fix.engine, kind: "login" }); router.push("/settings/engines"); }
  };
  return (
    <Alert variant="quiet" className={className} role="alert" data-health-issue={issue.id}>
      <AlertTitle>Something needs fixing</AlertTitle>
      <AlertDescription>{issue.message}</AlertDescription>
      <AlertAction>
        {issue.fix.kind === "open"
          ? <Button size="sm" nativeButton={false} render={<Link href={issue.fix.href} />}>{issue.fix.label}</Button>
          : <ActionButton size="sm" action={() => run(issue.fix as Exclude<Fix, { kind: "open" }>)}>{issue.fix.label}</ActionButton>}
      </AlertAction>
    </Alert>
  );
}
