import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { isRunnable } from "@/convex/lib/engines";
import { Notice as T3Notice } from "~/t3/components/ui/Notice";

/**
 * While no engine can answer (none installed and signed in on a connected computer), said before a message goes
 * nowhere, as the dashboard says it above its composer. A phone doesn't install or sign in to engines (C3), so it
 * says where that is done: the Perry app on the computer, whose Settings → Engines does it with buttons.
 */
export function NoEngineNotice({ serverKey }: { serverKey: string }) {
  // Not known, nothing is said: the chat goes on without it.
  const computers = useOptionalQuery(api.engines.list, { key: serverKey }, { missingOk: true }).value;
  if (!computers) return null;
  const ready = computers.some((computer) => computer.online && computer.engines.some((engine) => isRunnable(engine.kind) && engine.installed && engine.signedIn && engine.update?.need !== "required"));
  if (ready) return null;
  return <T3Notice icon="exclamationmark.triangle" message="Perry can't answer yet: no engine is installed and signed in on your computer. Open Perry on that computer and choose Settings → Engines to install and sign in to one." />;
}
