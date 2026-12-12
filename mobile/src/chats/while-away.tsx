import { router } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { AwayRef } from "@/convex/away";
import { LOOK_MS, wasAway } from "@/lib/away";
import { readKeptNow, writeKept } from "~/chats/kept";
import { serverNow } from "~/perry/clock";
import { Button, Text } from "~/ui";

/** When this phone last looked, and the gap still to be told if it was not dismissed: kept, so a closed app tells it when it opens. */
type Kept = { looked?: number; pending?: number };
/** One file for each Perry paired, so a phone paired anew to another computer starts clean. */
const keptOf = (serverId: string) => `away-${serverId}`;

const href = (ref: AwayRef) => {
  switch (ref.kind) {
    case "chat": return `/chat/${ref.id}` as const;
    case "meeting": return `/meeting/${ref.id}` as const;
    case "needs-you": return "/needs-you" as const;
    case "todos": return "/todos" as const;
  }
};

/** From when this phone was away, or null: checked when the app comes to the front, and every few minutes while it is. */
function useAwaySince(serverId: string): [number | null, () => void] {
  const KEPT = keptOf(serverId);
  const [since, setSince] = useState<number | null>(() => readKeptNow<Kept>(KEPT)?.pending ?? null);
  useEffect(() => {
    const look = () => {
      const kept = readKeptNow<Kept>(KEPT) ?? {};
      const now = serverNow();
      let pending = kept.pending;
      if (pending === undefined && wasAway(kept.looked ?? null, now)) pending = kept.looked;
      writeKept(KEPT, { looked: now, ...(pending !== undefined ? { pending } : {}) });
      setSince(pending ?? null);
    };
    look();
    const timer = setInterval(() => { if (AppState.currentState === "active") look(); }, LOOK_MS);
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") look(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [KEPT]);
  return [since, () => { writeKept(KEPT, { looked: serverNow() }); setSince(null); }];
}

/** What happened since this phone last looked, once, after a few hours away: the same lines the dashboard shows. */
export function WhileAway({ serverKey, serverId }: { serverKey: string; serverId: string }) {
  const [since, dismiss] = useAwaySince(serverId);
  const summary = useOptionalQuery(api.away.summary, since === null ? "skip" : { key: serverKey, since }, { missingOk: true }).value;
  const seen = useMutation(api.away.seen);
  const done = () => { dismiss(); void seen({ key: serverKey, at: serverNow() }).catch(() => {}); };
  const empty = summary !== undefined && summary.sections.length === 0;
  useEffect(() => { if (empty) dismiss(); }, [empty]); // eslint-disable-line react-hooks/exhaustive-deps
  if (since === null || !summary || empty) return null;
  return (
    <View accessibilityRole="summary" className="gap-2 rounded-2xl bg-card p-3" testID="while-away">
      <Text variant="heading">While you were away</Text>
      {summary.sections.map((section) => (
        <View key={section.section} className="gap-1">
          <Text variant="muted">{section.title}</Text>
          {section.lines.map((line, index) => (
            <Pressable key={index} accessibilityRole="link" onPress={() => router.push(href(line.ref))}><Text>{line.text}</Text></Pressable>
          ))}
        </View>
      ))}
      <View className="flex-row"><Button variant="secondary" label="Dismiss" onPress={done} /></View>
    </View>
  );
}
