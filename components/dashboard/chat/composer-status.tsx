"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Fix } from "@/convex/health";
import { timeOf } from "@/lib/format";
import { useSession } from "@/lib/session";
import { ActionButton } from "../common";
import { useEngineChoices } from "../default-engine";

type Trouble = { id: string; message: string; fix: Fix };
const ENGINES = "/settings/engines";

/**
 * The one line under the message box: normally its hint (`children`), and while something in Perry's setup needs the
 * owner, that instead, with the one thing that fixes it beside it. Only ever one, the most blocking: a computer that
 * isn't answering is also why no engine is, so saying both said one problem twice. It takes the hint's place, so
 * nothing on the page moves for it.
 */
export function ComposerStatus({ assistant, offline, updating = false, limit, chooseEngine, connections = true, keepHint = false, children }: {
  assistant: string;
  /** Out of Perry's reach since then; nothing else about how things stand can be known meanwhile. */
  offline: number | null;
  /** Out of reach because he is being updated. */
  updating?: boolean;
  /** The plan's limit is near or reached: said when nothing else is wrong. */
  limit?: { title: string; detail: string } | null;
  /** No default engine, and none picked for this chat. */
  chooseEngine: boolean;
  /** Also say that a connected app's sign-in expired, which stops no reply. */
  connections?: boolean;
  /** The hint says something of its own (where a message goes), so it stays under the trouble. */
  keepHint?: boolean;
  /** The hint; none where there is no box to write in. */
  children?: ReactNode;
}) {
  const { dashboardKey } = useSession();
  const router = useRouter();
  // A Perry from before this has no such function, and then the engines alone say how things stand.
  const issues = useOptionalQuery(api.health.issues, { key: dashboardKey }, { missingOk: true }).value;
  const engines = useEngineChoices();
  const requestAuth = useMutation(api.engines.requestAuth);
  const requestUpdate = useMutation(api.engineUpdates.request);
  const requestInstall = useMutation(api.engineUpdates.install);
  const isConnection = (issue: Trouble) => issue.id.startsWith("connector:");
  const trouble: Trouble | undefined = issues?.find((issue) => !isConnection(issue))
    ?? (chooseEngine ? { id: "engine-choice", message: `Choose the engine ${assistant} thinks with.`, fix: { kind: "open", href: ENGINES, label: "Choose" } }
      : engines && !engines.some((engine) => engine.ready) ? { id: "engine-none", message: `${assistant} can't answer yet: no engine is set up.`, fix: { kind: "open", href: ENGINES, label: "Set up an engine" } }
      // A plan's limit stops replies and an expired connection doesn't, so the limit is said first.
      : connections && !limit ? issues?.find(isConnection) : undefined);
  if (offline !== null) return <Line id="offline" below={keepHint && children}>
    {updating
      ? <span data-update-restarting><b>Updating {assistant}…</b> This page reloads by itself when {assistant} is back. Messages you send now go then.</span>
      : <span data-offline><b>Offline.</b> Showing what {assistant} had at {timeOf(offline)}. Messages you send now go when {assistant} is back.</span>}
  </Line>;
  if (!trouble) return limit ? <Line id="limit" below={keepHint && children}>{limit.title}. {limit.detail} <Link href={`${ENGINES}?find=Engines`} className="link font-medium">See usage</Link></Line> : children;
  const run = async (fix: Exclude<Fix, { kind: "open" }>) => {
    if (fix.kind === "update") await requestUpdate({ key: dashboardKey, runnerId: fix.runnerId, engine: fix.engine });
    else if (fix.kind === "install") await requestInstall({ key: dashboardKey, runnerId: fix.runnerId, engine: fix.engine });
    // Signing in goes on where the page or code the engine gives is shown.
    else { await requestAuth({ key: dashboardKey, runnerId: fix.runnerId, engine: fix.engine, kind: "login" }); router.push(ENGINES); }
  };
  const { fix } = trouble;
  return <Line id={trouble.id} below={keepHint && children}>
    {trouble.message}{" "}
    {fix.kind === "open" ? <Link href={fix.href} className="link font-medium">{fix.label}</Link>
      : <ActionButton variant="link" size="sm" className="h-auto p-0 align-baseline text-xs font-medium" action={() => run(fix)}>{fix.label}</ActionButton>}
  </Line>;
}

function Line({ id, below, children }: { id: string; below: ReactNode; children: ReactNode }) {
  return <>
    <p className="mt-2 text-center text-xs text-pretty text-muted-foreground [&_b]:font-medium [&_b]:text-foreground" role="status" data-composer-status={id}>
      <span className="mr-1.5 inline-block size-1.5 rounded-full bg-warning align-middle" aria-hidden />
      {children}
    </p>
    {below}
  </>;
}
