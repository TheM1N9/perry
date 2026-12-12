import { useState } from "react";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { Button, Notice } from "~/ui";

/**
 * What is wrong with Perry's setup, with the fix beside it (convex/health.ts). An engine too old or missing is updated or
 * installed from here; a sign-in or a connection that expired needs the computer's own screen (C3), so it says so. A Perry
 * from before it says nothing, and nothing shows.
 */
export function HealthNotice({ serverKey }: { serverKey: string }) {
  const issue = useOptionalQuery(api.health.issues, { key: serverKey }, { missingOk: true }).value?.[0];
  const update = useMutation(api.engineUpdates.request);
  const install = useMutation(api.engineUpdates.install);
  const [state, setState] = useState<{ id: string; busy: boolean; error?: string }>({ id: "", busy: false });
  if (!issue) return null;
  const { fix } = issue;
  const act = async () => {
    if (fix.kind !== "update" && fix.kind !== "install") return;
    setState({ id: issue.id, busy: true });
    try {
      await (fix.kind === "update" ? update : install)({ key: serverKey, runnerId: fix.runnerId, engine: fix.engine });
      setState({ id: issue.id, busy: false });
    } catch (cause) {
      setState({ id: issue.id, busy: false, error: errorText(cause) });
    }
  };
  const mine = state.id === issue.id ? state : { busy: false, error: undefined };
  const oneTap = fix.kind === "update" || fix.kind === "install";
  return (
    <Notice message={`${issue.message}${oneTap ? "" : " Fix it in the Perry app on your computer."}${mine.error ? ` ${mine.error}` : ""}`}>
      {oneTap ? <Button variant="secondary" label={fix.label} busy={mine.busy} onPress={() => void act()} /> : null}
    </Notice>
  );
}
