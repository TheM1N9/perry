/** A chat's name, from its menu. Renamed elsewhere meanwhile (or by Perry, naming it), it says so instead of replacing that. */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { BackendError } from "@/client/backend";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { useUnsent } from "~/perry/unsent";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { ListSection } from "~/t3/components/ui/ListSection";
import { Sheet } from "~/ui/sheet";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function RenameChat() {
  const { id: param } = useLocalSearchParams<{ id: string }>();
  const id = param as Id<"conversations">;
  const { session, connection } = usePerry();
  const { key } = session!.server;
  // Open under this, so it is there at once.
  const chat = useOptionalQuery(api.dashboard.getChat, { key, id }).value;
  const rename = useMutation(api.dashboard.renameChat);
  /** What was typed, over the name it was typed over; unset once Perry refused it, which the owner has read: saving again means it. */
  const [typed, setTyped] = useState<{ title: string; over?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const shown = useRef(true);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const title = typed?.title ?? chat?.title ?? "";
  useUnsent(typed && title !== chat?.title ? title : "");
  const ready = Boolean(chat && title.trim()) && connection.status === "online" && !saving;
  const save = async () => {
    if (!ready || !chat) return;
    if (!typed || typed.title.trim() === chat.title) return router.back();
    setSaving(true);
    setProblem("");
    try {
      await rename.withOptimisticUpdate((store, args) => {
        const now = store.getQuery(api.dashboard.getChat, { key, id });
        if (now) store.setQuery(api.dashboard.getChat, { key, id }, { ...now, title: args.title });
      })({ key, id, title: typed.title.trim(), previous: typed.over ?? chat.title });
      if (shown.current) router.back();
    } catch (cause) {
      setProblem(errorText(cause));
      if (cause instanceof BackendError && cause.status === 400) setTyped({ title: typed.title });
      setSaving(false);
    }
  };
  return (
    <Sheet title="Rename chat" testID="rename-chat">
      <ListSection>
        <AppTextInput testID="chat-name" className="min-h-[48px] rounded-none border-0 bg-transparent px-[14px]" accessibilityLabel="Chat name" value={title} maxLength={100} autoFocus selectTextOnFocus editable={!saving} returnKeyType="done"
          onChangeText={(next) => setTyped({ title: next, ...(typed ? { over: typed.over } : { over: chat?.title ?? "" }) })} onSubmitEditing={() => void save()} />
      </ListSection>
      {problem ? <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">{problem}</Text> : null}
      <Button label="Save" tone="primary" fullWidth loading={saving} disabled={!ready} onPress={() => void save()} />
    </Sheet>
  );
}
