/**
 * A project: its name and the owner's instructions for every chat in it. As /project/new it makes one, chosen at once
 * for what it was made for (`what`). Deleting it asks first: what Perry remembered for it can't come back.
 */
import { router, useLocalSearchParams } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/format";
import { useAsk } from "~/board/ask";
import { useQuiet } from "~/chats/picks";
import { madeProject, removedProject, useProjects, type For } from "~/chats/projects";
import { usePerry } from "~/perry/provider";
import { useUnsent } from "~/perry/unsent";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { ListSection } from "~/t3/components/ui/ListSection";
import { Sheet } from "~/ui/sheet";

export { ScreenError as ErrorBoundary } from "~/ui";

/** As Perry keeps them (convex/projects.ts). */
const NAME_LIMIT = 80;
const INSTRUCTIONS_LIMIT = 8000;
const FIELD = "rounded-none border-0 bg-transparent px-[14px]";

export default function ProjectSheet() {
  const { id: param, what = "shown" } = useLocalSearchParams<{ id: string; what?: For }>();
  const fresh = param === "new";
  const id = param as Id<"projects">;
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const known = useProjects(session!.server)?.find((project) => project.id === id);
  // Held by Chats while it shows this project, so it is there at once.
  const { value: project } = useQuiet(api.projects.get, fresh ? "skip" : { key, id });
  // What was typed here; until something is, it shows what Perry has.
  const [name, setName] = useState<string | null>(null);
  const [instructions, setInstructions] = useState<string | null>(null);
  const create = useMutation(api.projects.create);
  const rename = useMutation(api.projects.rename);
  const instruct = useMutation(api.projects.setInstructions);
  const remove = useMutation(api.projects.remove);
  const [ask, askSheet] = useAsk();
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState(false);

  const offline = connection.status !== "online";
  const wasName = project?.name ?? known?.name ?? "";
  const nextName = (name ?? wasName).replace(/\s+/g, " ").trim();
  const loaded = fresh || Boolean(project);
  const gone = !fresh && project === null;

  // Swiped down over something typed, it asks; saved, deleted or let go of, it closes.
  const typed = nextName !== wasName || (instructions !== null && instructions.trim() !== (project?.instructions ?? ""));
  useUnsent(typed && !done && !gone ? `${nextName} ${instructions ?? ""}` : "");
  usePreventRemove(!done && !gone && (typed || busy !== null), () => {
    if (!busy) ask({ title: fresh ? "Discard this project?" : "Discard your changes?", choice: { label: "Discard", destructive: true }, onChoose: () => setDone(true) });
  });
  useEffect(() => { if (done) router.back(); }, [done]);

  const run = async (doing: "save" | "delete", work: () => Promise<void>) => {
    if (busy) return;
    setBusy(doing);
    setProblem("");
    try {
      await work();
      setDone(true);
    } catch (cause) {
      setProblem(errorText(cause));
      setBusy(null);
    }
  };
  const save = () => run("save", async () => {
    if (fresh) {
      const made = await create({ key, name: nextName, instructions: instructions ?? "" });
      madeProject(serverId, what, { id: made, name: nextName });
      return;
    }
    if (nextName !== wasName) await rename({ key, id, name: nextName });
    if (instructions !== null && instructions.trim() !== project?.instructions) await instruct({ key, id, instructions });
  });
  const askDelete = () => ask({
    title: `Delete “${wasName}”?`,
    message: "Its chats and notes stay. What Perry remembers for it is deleted.",
    choice: { label: "Delete project", destructive: true },
    onChoose: () => void run("delete", async () => { await remove({ key, id }); removedProject(serverId, id); }),
  });

  if (gone) return <Sheet title="Project" testID="project"><Text className="px-1 text-base text-foreground-muted">This project was deleted.</Text></Sheet>;
  return (
    <Sheet title={fresh ? "New project" : "Project"} testID="project">
      {offline ? <Text className="px-1 text-sm text-foreground-muted">{fresh ? "You can make it once Perry is connected." : "You can change it once Perry is connected."}</Text> : null}
      <ListSection>
        <AppTextInput testID="project-name" className={`${FIELD} min-h-[48px]`} accessibilityLabel="Name" placeholder="Name" value={name ?? wasName} maxLength={NAME_LIMIT} autoFocus={fresh} editable={!busy} returnKeyType="next" onChangeText={setName} />
        <View className="ml-[14px] h-px bg-separator" />
        <AppTextInput testID="project-instructions" className={`${FIELD} max-h-[220px] min-h-[116px] pt-3`} accessibilityLabel="Instructions" placeholder={loaded ? "Instructions for every chat in it" : ""} value={instructions ?? project?.instructions ?? ""}
          maxLength={INSTRUCTIONS_LIMIT} multiline textAlignVertical="top" editable={loaded && !busy} onChangeText={setInstructions} />
      </ListSection>
      {problem ? <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">{problem}</Text> : null}
      <View className="gap-[10px]">
        <Button label={fresh ? "Create" : "Save"} tone="primary" fullWidth loading={busy === "save"} disabled={offline || !loaded || !nextName || busy !== null} onPress={() => void save()} />
        {fresh ? null : <Button label="Delete project" tone="danger" fullWidth loading={busy === "delete"} disabled={offline || busy !== null} onPress={askDelete} />}
      </View>
      {askSheet}
    </Sheet>
  );
}
