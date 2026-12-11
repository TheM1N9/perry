/**
 * When Perry on the computer and this app are not the same age (perry/skew.ts), said where it is noticed with the fix
 * beside it: a Perry behind this app is updated from here (as Settings' row does: convex/updates.ts), and an app
 * behind Perry is updated by the app's own update (app-update.ts). Gone once the two agree.
 */
import { useFocusEffect } from "expo-router";
import { useEffect, useState } from "react";
import { WriteOutcomeUnknownError } from "@/client/backend";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { skewOf } from "~/perry/skew";
import { usePerry } from "~/perry/provider";
import { Button, Notice } from "~/ui";
import { check, install, restartWhenSent, UPDATES, updateRowInFront, useAppUpdate } from "./app-update";
import { keepNote, useUpdateNote } from "./perry-note";

export function VersionSkewNotice() {
  const { connection } = usePerry();
  if (connection.status !== "online") return null;
  const skew = skewOf(connection.version);
  if (!skew) return null;
  return skew.kind === "behind" ? <PerryBehind lost={skew.lost} /> : <AppBehind />;
}

function PerryBehind({ lost }: { lost: string[] }) {
  const { connection, session } = usePerry();
  const { key, serverId } = session!.server;
  const name = connection.status === "online" && connection.version.name || "your computer";
  // A Perry from before updates could be asked has no status to read: then only the words are left.
  const view = useOptionalQuery(api.updates.status, { key }, { missingOk: true }).value;
  const update = useMutation(api.updates.update);
  const note = useUpdateNote(serverId);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const running = view?.state === "updating" || view?.state === "waiting" || view?.state === "downloading" || Boolean(note);
  const ask = async () => {
    setBusy(true);
    setRefused(false);
    try {
      const { waitingFor } = await update({ key });
      keepNote({ serverId, at: Date.now(), before: view?.last?.id, mine: true, waiting: Boolean(waitingFor) });
    } catch (cause) {
      // Only the answer may be lost: Perry did hear.
      if (cause instanceof WriteOutcomeUnknownError) keepNote({ serverId, at: Date.now(), before: view?.last?.id, mine: true, waiting: true });
      else setRefused(true);
    } finally { setBusy(false); }
  };
  const can = view?.supervised && view.behind > 0 && !refused;
  return (
    <Notice message={`Perry on ${name} is older than this app, so ${lost.join(" and ")} won't work yet.${can || running ? "" : ` Open Perry on ${name} and choose Update Perry in its menu.`}`}>
      {can || running ? <Button variant="secondary" label={running ? "Updating…" : `Update Perry on ${name}`} busy={busy || running} disabled={running} onPress={() => void ask()} /> : null}
    </Notice>
  );
}

function AppBehind() {
  const update = useAppUpdate();
  // As Settings' row does: an update taken here restarts the app once it is downloaded and no message is on its way.
  useFocusEffect(updateRowInFront);
  const waiting = update.kind === "waiting";
  useEffect(() => waiting ? restartWhenSent() : undefined, [waiting]);
  // Only an iPhone can take an update of the app (app-update.ts): elsewhere there is nothing here to do.
  if (!UPDATES) return null;
  const ready = update.kind === "available" || update.kind === "ready";
  const busy = update.kind === "checking" || update.kind === "downloading" || waiting || update.kind === "restarting";
  const why = update.kind === "failed" ? ` ${update.why}` : update.kind === "build" ? " It needs a new install of the app." : "";
  return (
    <Notice message={`Perry on your computer is newer than this app, so some of what it can do isn't here yet.${why}`}>
      <Button variant="secondary" label={ready ? "Update the app" : "Check for app updates"} busy={busy} onPress={() => { if (ready) void install(); else check(true); }} />
    </Notice>
  );
}
