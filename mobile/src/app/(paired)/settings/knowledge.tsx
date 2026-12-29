import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { editDraft, routineConflict, useKnowledge, type Draft, type Item } from "@/client/knowledge";
import { useAsk } from "~/board/ask";
import { UPDATE_PERRY } from "~/perry/skew";
import { usePerry } from "~/perry/provider";
import { canExport, exportData } from "~/settings/export";
import { SettingsPage } from "~/settings/page";
import { ListSection } from "~/t3/components/ui/ListSection";
import { Button, Loading, Text } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Knowledge() {
  const { connection } = usePerry();
  if (connection.status === "online" && !connection.version.features.includes("knowledge")) {
    return <SettingsPage><Text>{UPDATE_PERRY}</Text></SettingsPage>;
  }
  return <KnowledgePage />;
}

function KnowledgePage() {
  const { session, connection } = usePerry();
  const server = session!.server;
  const groups = useKnowledge(server.key);
  const [ask, sheet] = useAsk();
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  // A switch of address for the same pairing needn't interrupt a working download.
  useEffect(() => () => current.current?.abort(), [server.key]);
  async function download() {
    if (current.current) return;
    const controller = current.current = new AbortController();
    setBusy(true);
    try { await exportData(server, controller.signal); }
    catch { if (!controller.signal.aborted) ask({ title: "Couldn’t export your data", message: "Check your connection and storage, then try again." }); }
    finally { current.current = null; setBusy(false); }
  }
  if (!groups) return <Loading label="Loading…" />;
  return <SettingsPage testID="knowledge">
    {canExport ? <Button label="Export your data" disabled={connection.status !== "online"} busy={busy} onPress={() => void download()} />
      : <Text variant="muted">Export your data from the dashboard or phone app.</Text>}
    {groups.map(group => <ListSection key={group.title} title={group.title}>
      {group.items.length ? group.items.map(item => <Row key={item.id} item={item} />)
        : <Text className="p-4" variant="muted">{group.empty}</Text>}
      {group.more ? <View className="p-3"><Button label="Show more" variant="secondary" onPress={group.more} /></View> : null}
    </ListSection>)}
    {sheet}
  </SettingsPage>;
}

function Row({ item }: { item: Item }) {
  const [ask, sheet] = useAsk();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { ask({ title: "Couldn’t save", message: error instanceof Error ? error.message : "Please try again." }); }
    finally { setBusy(false); }
  };
  const remove = item.removeLabel ?? "Delete";
  return <View className="gap-2 border-b border-border p-4">
    <Text variant="heading">{item.title}</Text>
    {draft ? <>
      {Object.entries(draft.values).map(([name, value]) => {
        const conflict = routineConflict(draft, item, name);
        return <View key={name} className="gap-1">
          <Text variant="muted">{name}</Text>
          <TextInput accessibilityLabel={name} multiline editable={!busy} value={value} className="min-h-11 rounded-lg border border-border p-3 text-base text-foreground"
            onChangeText={text => setDraft({ ...draft, values: { ...draft.values, [name]: text } })} />
          {conflict && <View className="gap-2 rounded-lg border border-border p-3">
            <Text variant="heading">{name} changed elsewhere</Text>
            <Text selectable>{conflict.saved}</Text>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Use saved" disabled={busy} variant="secondary" onPress={() => setDraft(conflict.choose(false))} />
              <Button label="Keep mine" disabled={busy} variant="secondary" onPress={() => setDraft(conflict.choose(true))} />
            </View>
          </View>}
        </View>;
      })}
      <View className="flex-row gap-2">
        <Button label="Save" busy={busy} onPress={() => void run(async () => { await draft.save(draft.values, draft.original); setDraft(undefined); })} />
        <Button label="Cancel" disabled={busy} variant="secondary" onPress={() => setDraft(undefined)} />
      </View>
    </> : <>
      {item.detail ? <Text variant="muted" numberOfLines={3}>{item.detail}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {item.action && <Button label={item.action.label} disabled={busy} variant="secondary" onPress={() => void run(item.action!.run)} />}
        {(item.fields || item.load) && <Button label="Edit" disabled={busy} variant="secondary" onPress={() => void run(async () => setDraft(await editDraft(item)))} />}
        {item.remove && <Button label={remove} disabled={busy} variant="secondary" onPress={() => ask({
          title: remove + "?", message: item.warning ?? item.title, choice: { label: remove, destructive: true }, onChoose: () => void run(item.remove!),
        })} />}
      </View>
    </>}
    {sheet}
  </View>;
}
