/** Pause Perry: the same switch as the dashboard's "Pause all work" (convex/pause.ts). */
import { useState } from "react";
import { View } from "react-native";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { space } from "~/theme";
import { Button, Notice, Text } from "~/ui";

export function PauseSettings() {
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const { value: view, unavailable } = useOptionalQuery(api.pause.status, { key });
  const set = useMutation(api.pause.set);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (paused: boolean) => {
    setConfirming(false);
    setSaving(true);
    setError(null);
    set({ key, paused }).catch((caught: unknown) => setError(errorText(caught))).finally(() => setSaving(false));
  };

  const paused = Boolean(view?.paused);
  const disabled = !view || connection.status !== "online";
  const missed = view?.missed.length ?? 0;
  return (
    <View style={{ gap: space[2] }}>
      <Text variant="heading">Pause</Text>
      <Text variant="muted" accessibilityLiveRegion="polite">
        {unavailable ? "Perry can't say whether it is paused right now." : !view ? "Checking…" : paused ? "Paused. Nothing runs until you resume." : "Running."}
      </Text>
      {paused ? (
        <Button label="Resume Perry" busy={saving} disabled={disabled} onPress={() => change(false)} />
      ) : confirming ? (
        <>
          <Text variant="muted">This stops current replies and tasks, and prevents schedules, watches and new replies from starting until you resume. Completed actions are not undone.</Text>
          <Button variant="destructive" label="Pause all work" busy={saving} disabled={disabled} onPress={() => change(true)} />
          <Button variant="secondary" label="Cancel" onPress={() => setConfirming(false)} />
        </>
      ) : (
        <Button variant="secondary" label="Pause Perry" busy={saving} disabled={disabled} onPress={() => setConfirming(true)} />
      )}
      {!paused && missed ? <Text variant="muted">{missed === 1 ? "1 schedule" : `${missed} schedules`} missed a run while paused. Run or skip them in the Dashboard tab.</Text> : null}
      {error ? <Notice message={error} /> : null}
    </View>
  );
}
